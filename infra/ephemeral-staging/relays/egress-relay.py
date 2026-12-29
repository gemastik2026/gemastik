#!/usr/bin/env python3
from __future__ import annotations

import argparse
import asyncio
import contextlib
import errno
import fcntl
import os
import select
import shutil
import signal
import socket
import struct
import sys
from collections import deque
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Sequence

TUNSETIFF = 0x400454CA
IFF_TAP = 0x0002
IFF_NO_PI = 0x1000
MAX_FRAME_BYTES = 65536
MAX_QUEUE_BYTES = 4 * 1024 * 1024

CHAIN_IN = "GEM-EG-IN"
CHAIN_OUT = "GEM-EG-OUT"
CHAIN_HOST = "GEM-EG-HOST"
COMMENT = "gemastik-egress"

BLOCKED_CIDRS = [
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "224.0.0.0/4",
    "240.0.0.0/4",
]


def log(message: str) -> None:
    sys.stderr.write(f"egress-relay: {message}\n")
    sys.stderr.flush()


async def _run_process(command: Sequence[str]) -> tuple[int, str, str]:
    process = await asyncio.create_subprocess_exec(
        "/usr/bin/env",
        "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        *command,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await process.communicate()
    code = process.returncode if process.returncode is not None else 0
    return code, stdout.decode("utf-8", "replace"), stderr.decode("utf-8", "replace")


def run_process(command: Sequence[str]) -> tuple[int, str, str]:
    return asyncio.run(_run_process(command))


def iptables_binary() -> str:
    found = shutil.which("iptables")
    if found is not None:
        return found
    return "/usr/sbin/iptables"


def ip_binary() -> str:
    found = shutil.which("ip")
    if found is not None:
        return found
    return "/usr/sbin/ip"


def default_route_iface() -> str | None:
    try:
        lines = Path("/proc/net/route").read_text(encoding="ascii").splitlines()[1:]
    except OSError:
        return None
    for line in lines:
        fields = line.split()
        if len(fields) < 4:
            continue
        if fields[1] == "00000000":
            destination = int(fields[1], 16)
            mask = int(fields[7], 16) if len(fields) > 7 else 0
            if destination == 0 and mask == 0:
                return fields[0]
    return None


def host_ipv4_addresses() -> list[str]:
    result: list[str] = []
    try:
        code, output, _ = run_process([ip_binary(), "-4", "-o", "addr", "show", "scope", "global"])
    except OSError:
        return result
    if code != 0:
        return result
    for line in output.splitlines():
        parts = line.split()
        if "inet" in parts:
            index = parts.index("inet")
            if index + 1 < len(parts):
                addr = parts[index + 1].split("/")[0]
                if addr and addr not in result:
                    result.append(addr)
    return result


class Firewall:
    def __init__(
        self,
        tap_name: str,
        guest_cidr: str,
        wan_iface: str,
        dns_servers: list[str],
    ) -> None:
        self.iptables = iptables_binary()
        self.tap_name = tap_name
        self.guest_cidr = guest_cidr
        self.wan_iface = wan_iface
        self.dns_servers = dns_servers
        self.added = False
        self.forward_changed = False
        self.previous_forward: str | None = None
        self.host_ips: list[str] = []
        self.jump_specs: list[tuple[str | None, list[str]]] = [
            (
                None,
                ["FORWARD", "-i", tap_name, "-m", "comment", "--comment", COMMENT, "-j", CHAIN_IN],
            ),
            (
                None,
                ["FORWARD", "-o", tap_name, "-m", "comment", "--comment", COMMENT, "-j", CHAIN_OUT],
            ),
            (
                None,
                ["INPUT", "-i", tap_name, "-m", "comment", "--comment", COMMENT, "-j", CHAIN_HOST],
            ),
            (
                "nat",
                [
                    "POSTROUTING",
                    "-s",
                    guest_cidr,
                    "-o",
                    wan_iface,
                    "-m",
                    "comment",
                    "--comment",
                    COMMENT,
                    "-j",
                    "MASQUERADE",
                ],
            ),
        ]

    def run(self, args: Sequence[str], table: str | None = None, check: bool = False) -> int:
        command = [self.iptables]
        if table is not None:
            command.extend(["-t", table])
        command.extend(args)
        code, _, stderr = run_process(command)
        if code != 0 and not check:
            message = stderr.strip() or f"exit {code}"
            raise RuntimeError(f"iptables {' '.join(args)} gagal: {message}")
        return code

    def _chain_exists(self, chain: str, table: str | None = None) -> bool:
        return self.run(["-S", chain], table=table, check=True) == 0

    def _remove_rules(self) -> None:
        for table, spec in self.jump_specs:
            while self.run(["-D", *spec], table=table, check=True) == 0:
                pass
        for table, chain in ((None, CHAIN_IN), (None, CHAIN_OUT), (None, CHAIN_HOST)):
            if self._chain_exists(chain, table=table):
                self.run(["-F", chain], table=table, check=True)
                self.run(["-X", chain], table=table, check=True)

    def apply(self) -> None:
        self._remove_rules()
        for table, spec in self.jump_specs:
            self.run(["-D", *spec], table=table, check=True)
        for chain in (CHAIN_IN, CHAIN_OUT, CHAIN_HOST):
            self.run(["-N", chain])

        self.run(
            [
                "-A",
                CHAIN_IN,
                "-m",
                "conntrack",
                "--ctstate",
                "ESTABLISHED,RELATED",
                "-j",
                "ACCEPT",
            ]
        )
        for cidr in BLOCKED_CIDRS:
            self.run(
                [
                    "-A",
                    CHAIN_IN,
                    "-d",
                    cidr,
                    "-j",
                    "REJECT",
                    "--reject-with",
                    "icmp-admin-prohibited",
                ]
            )
        self.host_ips = host_ipv4_addresses()
        for address in self.host_ips:
            self.run(
                [
                    "-A",
                    CHAIN_IN,
                    "-d",
                    f"{address}/32",
                    "-j",
                    "REJECT",
                    "--reject-with",
                    "icmp-admin-prohibited",
                ]
            )
        for server in self.dns_servers:
            self.run(
                [
                    "-A",
                    CHAIN_IN,
                    "-p",
                    "udp",
                    "-d",
                    server,
                    "--dport",
                    "53",
                    "-j",
                    "ACCEPT",
                ]
            )
            self.run(
                [
                    "-A",
                    CHAIN_IN,
                    "-p",
                    "tcp",
                    "-d",
                    server,
                    "--dport",
                    "53",
                    "-j",
                    "ACCEPT",
                ]
            )
        self.run(
            [
                "-A",
                CHAIN_IN,
                "-p",
                "tcp",
                "--dport",
                "443",
                "-m",
                "conntrack",
                "--ctstate",
                "NEW,ESTABLISHED",
                "-j",
                "ACCEPT",
            ]
        )
        self.run(["-A", CHAIN_IN, "-j", "REJECT", "--reject-with", "icmp-admin-prohibited"])

        self.run(
            [
                "-A",
                CHAIN_OUT,
                "-m",
                "conntrack",
                "--ctstate",
                "ESTABLISHED,RELATED",
                "-j",
                "ACCEPT",
            ]
        )
        self.run(["-A", CHAIN_OUT, "-j", "DROP"])
        self.run(["-A", CHAIN_HOST, "-j", "REJECT", "--reject-with", "icmp-admin-prohibited"])

        for table, spec in self.jump_specs:
            self.run(["-I", spec[0], "1", *spec[1:]], table=table)

        try:
            value = Path("/proc/sys/net/ipv4/ip_forward").read_text(encoding="ascii").strip()
            self.previous_forward = value
            if value != "1":
                Path("/proc/sys/net/ipv4/ip_forward").write_text("1\n", encoding="ascii")
                self.forward_changed = True
        except OSError as exc:
            log(f"tidak dapat memeriksa ip_forward: {exc}")
        self.added = True
        log(
            f"iptables aktif untuk {self.tap_name} ({self.guest_cidr} -> {self.wan_iface}); "
            f"dns={','.join(self.dns_servers)} host_ips={','.join(self.host_ips) or '-'}"
        )

    def cleanup(self) -> None:
        try:
            self._remove_rules()
        except (OSError, RuntimeError, ValueError) as exc:
            log(f"pembersihan iptables gagal: {exc}")
        if self.forward_changed and self.previous_forward is not None:
            try:
                Path("/proc/sys/net/ipv4/ip_forward").write_text(
                    f"{self.previous_forward}\n",
                    encoding="ascii",
                )
            except OSError as exc:
                log(f"gagal memulihkan ip_forward: {exc}")
        self.added = False


def create_tap(name: str) -> int:
    fd = os.open("/dev/net/tun", os.O_RDWR | os.O_CLOEXEC)
    try:
        ifreq = struct.pack("16sH22x", name.encode("utf-8")[:15], IFF_TAP | IFF_NO_PI)
        fcntl.ioctl(fd, TUNSETIFF, ifreq)
        actual = ifreq[:16].split(b"\0", 1)[0].decode("utf-8", "replace")
        if actual != name:
            log(f"TAP name berubah menjadi {actual}")
        os.set_blocking(fd, False)
    except (OSError, ValueError):
        os.close(fd)
        raise
    return fd


def configure_tap(name: str, gateway_ip: str, prefix_len: int) -> None:
    ipv6_disable = Path(f"/proc/sys/net/ipv6/conf/{name}/disable_ipv6")
    try:
        if ipv6_disable.exists():
            ipv6_disable.write_text("1\n", encoding="ascii")
    except OSError as exc:
        log(f"gagal menonaktifkan ipv6 {name}: {exc}")
    for command in (
        [ip_binary(), "link", "set", "dev", name, "up"],
        [ip_binary(), "addr", "replace", f"{gateway_ip}/{prefix_len}", "dev", name],
    ):
        code, _, stderr = run_process(command)
        if code != 0:
            raise RuntimeError(f"{' '.join(command)} gagal: {stderr.strip()}")


def bridge_loop(
    client_sock: socket.socket,
    tap_fd: int,
    stop_flag: list[bool],
    firewall: Firewall,
    tap_name: str,
    runtime_dir: Path,
    socket_path: Path,
) -> None:
    client_sock.setblocking(False)
    tap_queue: deque[bytes] = deque()
    sock_out = bytearray()
    sock_in = bytearray()
    first_frame_logged = False

    while not stop_flag[0]:
        readers = [client_sock, tap_fd]
        writers: list[socket.socket | int] = []
        if sock_out:
            writers.append(client_sock)
        if tap_queue:
            writers.append(tap_fd)
        try:
            readable, writable, _ = select.select(readers, writers, [], 0.25)
        except InterruptedError:
            continue
        except OSError as exc:
            if exc.errno == errno.EBADF:
                break
            raise

        if tap_fd in readable:
            try:
                packet = os.read(tap_fd, MAX_FRAME_BYTES)
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    packet = b""
                else:
                    log(f"gagal membaca TAP: {exc}")
                    break
            if len(packet) > MAX_FRAME_BYTES:
                continue
            if packet:
                if len(sock_out) + len(packet) + 4 > MAX_QUEUE_BYTES:
                    log("antrean socket penuh; frame dari TAP diabaikan")
                else:
                    sock_out.extend(struct.pack("!I", len(packet)))
                    sock_out.extend(packet)

        if client_sock in readable:
            data: bytes | None = None
            try:
                data = client_sock.recv(65536)
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                    log(f"socket error: {exc}")
                    break
            if data is not None:
                if data == b"":
                    log("koneksi QEMU ditutup")
                    break
                sock_in.extend(data)
                while True:
                    if len(sock_in) < 4:
                        break
                    frame_len = struct.unpack("!I", sock_in[:4])[0]
                    if frame_len == 0 or frame_len > MAX_FRAME_BYTES:
                        log(f"frame stream tidak valid: length={frame_len}")
                        stop_flag[0] = True
                        break
                    if len(sock_in) < 4 + frame_len:
                        break
                    frame = bytes(sock_in[4 : 4 + frame_len])
                    del sock_in[: 4 + frame_len]
                    if not first_frame_logged:
                        log(
                            f"frame pertama dari QEMU: {frame_len} byte (framing 4-byte big-endian)"
                        )
                        first_frame_logged = True
                    if len(tap_queue) >= 4096:
                        log("antrean TAP penuh; frame dari guest diabaikan")
                    else:
                        tap_queue.append(frame)

        if client_sock in writable and sock_out:
            try:
                written = client_sock.send(sock_out[:65536])
                if written <= 0:
                    break
                del sock_out[:written]
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                    log(f"gagal menulis stream QEMU: {exc}")
                    break

        if tap_fd in writable and tap_queue:
            while tap_queue:
                frame = tap_queue[0]
                try:
                    written = os.write(tap_fd, frame)
                except OSError as exc:
                    if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                        break
                    log(f"gagal menulis TAP: {exc}")
                    stop_flag[0] = True
                    break
                if written != len(frame):
                    log(f"tulisan TAP tidak lengkap ({written}/{len(frame)})")
                tap_queue.popleft()

    with contextlib.suppress(OSError):
        socket_path.unlink()
    with contextlib.suppress(OSError):
        runtime_dir.rmdir()


def main() -> int:
    parser = argparse.ArgumentParser(description="Gemastik ephemeral egress relay")
    parser.add_argument("--socket-path", default="/run/gemastik-ephemeral/egress.sock")
    parser.add_argument("--tap-name", default="gemjittap0")
    parser.add_argument("--guest-cidr", default="10.77.0.0/24")
    parser.add_argument("--gateway-ip", default="10.77.0.1")
    parser.add_argument("--prefix-len", type=int, default=24)
    parser.add_argument("--wan-iface", default=None)
    parser.add_argument("--dns", default="1.1.1.1,8.8.8.8")
    args = parser.parse_args()

    if not args.socket_path.startswith("/") or len(args.socket_path) > 100:
        log("path socket tidak valid")
        return 2
    dns_servers = [entry.strip() for entry in args.dns.split(",") if entry.strip()]
    wan_iface = args.wan_iface or default_route_iface()
    if wan_iface is None:
        log("interface WAN default tidak ditemukan")
        return 2

    socket_path = Path(args.socket_path)
    runtime_dir = socket_path.parent
    runtime_dir.mkdir(mode=0o750, parents=True, exist_ok=True)
    socket_path.unlink(missing_ok=True)

    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        server.bind(args.socket_path)
        os.chmod(args.socket_path, 0o600)
        server.listen(1)
    except OSError as exc:
        log(f"gagal listen {args.socket_path}: {exc}")
        server.close()
        return 1

    stop_flag = [False]

    def handle_signal(_signum: int, _frame: object) -> None:
        stop_flag[0] = True

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    firewall = Firewall(args.tap_name, args.guest_cidr, wan_iface, dns_servers)
    tap_fd = -1
    client_sock: socket.socket | None = None
    exit_code = 0
    try:
        tap_fd = create_tap(args.tap_name)
        configure_tap(args.tap_name, args.gateway_ip, args.prefix_len)
        firewall.apply()
        log(f"listening di {args.socket_path}, menunggu koneksi QEMU")
        while not stop_flag[0]:
            try:
                readable, _, _ = select.select([server], [], [], 0.5)
            except InterruptedError:
                continue
            if readable:
                client_sock, _ = server.accept()
                break
        if client_sock is not None and not stop_flag[0]:
            log("koneksi QEMU diterima")
            bridge_loop(
                client_sock,
                tap_fd,
                stop_flag,
                firewall,
                args.tap_name,
                runtime_dir,
                socket_path,
            )
    except (OSError, RuntimeError, ValueError) as exc:
        log(f"error: {exc}")
        exit_code = 1
    finally:
        if client_sock is not None:
            with contextlib.suppress(OSError):
                client_sock.close()
        firewall.cleanup()
        if tap_fd >= 0:
            with contextlib.suppress(OSError):
                os.close(tap_fd)
        with contextlib.suppress(OSError):
            server.close()
        with contextlib.suppress(OSError):
            socket_path.unlink()
        with contextlib.suppress(OSError):
            runtime_dir.rmdir()
        log("relay berhenti dan pembersihan selesai")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
