#!/usr/bin/env python3
"""Compile creator-runtime/seccomp.json into a BPF filter for Bubblewrap.

The output is the inner child filter loaded with `bwrap --seccomp`, so it
applies only to the sandboxed child process. Its default action is
KILL_PROCESS: any syscall outside the allowlist kills the child. The compiler
is fail-hard: the image build aborts when libseccomp is missing, a listed
syscall cannot be resolved, or filter construction/export fails.
"""
import ctypes
import ctypes.util
import json
import os
import sys
from ctypes import c_char_p, c_int, c_uint32, c_void_p

seccomp_lib = ctypes.util.find_library("seccomp")
if seccomp_lib is None:
    print("FATAL: libseccomp not found", file=sys.stderr)
    sys.exit(1)
lib = ctypes.cdll.LoadLibrary(seccomp_lib)

SCMP_ACT_KILL_PROCESS = 0x80000000
SCMP_ACT_ALLOW = 0x7FFF0000

lib.seccomp_init.restype = c_void_p
lib.seccomp_init.argtypes = [c_uint32]

lib.seccomp_release.argtypes = [c_void_p]
lib.seccomp_release.restype = None

lib.seccomp_syscall_resolve_name.restype = c_int
lib.seccomp_syscall_resolve_name.argtypes = [c_char_p]

lib.seccomp_rule_add.restype = c_int
lib.seccomp_rule_add.argtypes = [c_void_p, c_uint32, c_int, c_uint32]

lib.seccomp_export_bpf.restype = c_int
lib.seccomp_export_bpf.argtypes = [c_void_p, c_int]


def compile_policy(json_path: str, bpf_path: str) -> None:
    with open(json_path) as f:
        policy = json.load(f)

    ctx = lib.seccomp_init(SCMP_ACT_KILL_PROCESS)
    if not ctx:
        print("FATAL: seccomp_init failed", file=sys.stderr)
        sys.exit(1)

    allow = policy.get("allow")
    if not isinstance(allow, list) or not allow:
        print("FATAL: policy must define a non-empty allow list", file=sys.stderr)
        lib.seccomp_release(ctx)
        sys.exit(1)

    for name in allow:
        if not isinstance(name, str) or not name:
            print(f"FATAL: invalid syscall entry in allow list: {name!r}", file=sys.stderr)
            lib.seccomp_release(ctx)
            sys.exit(1)
        syscall_num = lib.seccomp_syscall_resolve_name(name.encode())
        if syscall_num < 0:
            print(f"FATAL: unknown syscall '{name}' cannot be resolved", file=sys.stderr)
            lib.seccomp_release(ctx)
            sys.exit(1)
        rc = lib.seccomp_rule_add(ctx, SCMP_ACT_ALLOW, syscall_num, 0)
        if rc < 0:
            print(f"FATAL: seccomp_rule_add failed for '{name}': {rc}", file=sys.stderr)
            lib.seccomp_release(ctx)
            sys.exit(1)

    os.makedirs(os.path.dirname(bpf_path) or ".", exist_ok=True)
    fd = os.open(bpf_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    try:
        rc = lib.seccomp_export_bpf(ctx, fd)
        if rc < 0:
            print(f"FATAL: seccomp_export_bpf failed: {rc}", file=sys.stderr)
            lib.seccomp_release(ctx)
            sys.exit(1)
    finally:
        os.close(fd)

    lib.seccomp_release(ctx)
    print(f"seccomp BPF filter written to {bpf_path}", file=sys.stderr)


if __name__ == "__main__":
    json_path = sys.argv[1] if len(sys.argv) > 1 else "/opt/creator-shell-seccomp.json"
    bpf_path = sys.argv[2] if len(sys.argv) > 2 else "/opt/creator-shell-seccomp.bpf"
    compile_policy(json_path, bpf_path)
