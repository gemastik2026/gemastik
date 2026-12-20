import { Suspense } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/main";
import type * as ApiModule from "@/lib/api";

type AuthState = {
  isAuthenticated: boolean;
  isLoading: boolean;
};

const authState: AuthState = {
  isAuthenticated: false,
  isLoading: false,
};

const { loginMock, logoutMock } = vi.hoisted(() => ({
  loginMock: vi.fn(),
  logoutMock: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.isAuthenticated ? { id: 1, username: "admin", full_name: "Admin" } : null,
    isAuthenticated: authState.isAuthenticated,
    isLoading: authState.isLoading,
    login: loginMock,
    logout: logoutMock,
  }),
}));

vi.mock("@/contexts/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/layouts/LayoutSidebar", () => ({
  default: function LayoutSidebarMock() {
    return <Outlet />;
  },
}));

vi.mock("@/pages/admin/AdminDashboardPage", () => ({
  default: function AdminDashboardPageMock() {
    return <h1>Dashboard PPID</h1>;
  },
}));

vi.mock("@/pages/admin/AdminApplicationsPage", () => ({
  default: function AdminApplicationsPageMock() {
    return <h1>Daftar Permohonan</h1>;
  },
}));

vi.mock("@/pages/admin/AdminApplicationDetailPage", () => ({
  default: function AdminApplicationDetailPageMock() {
    return <h1>Detail Permohonan</h1>;
  },
}));

vi.mock("@/pages/admin/AdminObjectionsPage", () => ({
  default: function AdminObjectionsPageMock() {
    return <h1>Daftar Keberatan</h1>;
  },
}));

vi.mock("@/pages/admin/AdminObjectionDetailPage", () => ({
  default: function AdminObjectionDetailPageMock() {
    return <h1>Detail Keberatan</h1>;
  },
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof ApiModule>("@/lib/api");

  return {
    ...actual,
    apiFetch: vi.fn((path: string) => {
      if (path.includes("/dashboard/summary")) {
        return Promise.resolve({
          total: 0,
          pending: 0,
          approved: 0,
          rejected: 0,
          objections_total: 0,
          objections_pending: 0,
          objections_responded: 0,
        });
      }

      return Promise.resolve([]);
    }),
  };
});

function renderWithAuth(
  nextAuthState: AuthState,
  { initialEntries }: { initialEntries: string[] },
) {
  authState.isAuthenticated = nextAuthState.isAuthenticated;
  authState.isLoading = nextAuthState.isLoading;

  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <Suspense fallback={<div>Memuat...</div>}>
        <AppRoutes />
      </Suspense>
    </MemoryRouter>,
  );
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location-probe">{`${location.pathname}${location.search}${location.hash}`}</output>
  );
}

describe("route redirects", () => {
  beforeEach(() => {
    authState.isAuthenticated = false;
    authState.isLoading = false;
    loginMock.mockReset();
    logoutMock.mockReset();
  });

  it("sends an authenticated root visitor to /admin", async () => {
    renderWithAuth({ isLoading: false, isAuthenticated: true }, { initialEntries: ["/"] });

    expect(await screen.findByRole("heading", { name: /dashboard|beranda/i })).toBeInTheDocument();
  });

  it("sends an unauthenticated root visitor to /admin/login", async () => {
    renderWithAuth({ isLoading: false, isAuthenticated: false }, { initialEntries: ["/"] });

    expect(
      await screen.findByRole("heading", { name: /masuk/i }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("shows a full-page session status while authentication is loading", async () => {
    renderWithAuth({ isLoading: true, isAuthenticated: false }, { initialEntries: ["/"] });

    expect(await screen.findByText("Memeriksa sesi...", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /masuk|dashboard/i })).not.toBeInTheDocument();
  });

  it("does not render the login form while the login session is loading", async () => {
    renderWithAuth(
      { isLoading: true, isAuthenticated: false },
      { initialEntries: ["/admin/login"] },
    );

    expect(await screen.findByText("Memeriksa sesi...", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByLabelText("Username")).not.toBeInTheDocument();
  });

  it("does not render a public page for a former public path", async () => {
    renderWithAuth(
      { isLoading: false, isAuthenticated: false },
      { initialEntries: ["/permohonan"] },
    );

    expect(
      await screen.findByRole("heading", { name: /masuk/i }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/ajukan permohonan informasi/i)).not.toBeInTheDocument();
  });

  it("does not show a misleading public return link on the login page", async () => {
    renderWithAuth(
      { isLoading: false, isAuthenticated: false },
      { initialEntries: ["/admin/login"] },
    );

    expect(
      await screen.findByRole("heading", { name: /masuk/i }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /kembali ke beranda/i })).not.toBeInTheDocument();
  });

  it("shows validation feedback when username and password are empty", async () => {
    renderWithAuth(
      { isLoading: false, isAuthenticated: false },
      { initialEntries: ["/admin/login"] },
    );

    fireEvent.click(await screen.findByRole("button", { name: /^masuk$/i }));

    expect(await screen.findByText("Username wajib diisi")).toBeInTheDocument();
    expect(await screen.findByText("Password wajib diisi")).toBeInTheDocument();
  });

  it("shows an authentication alert when login fails", async () => {
    loginMock.mockRejectedValueOnce(new Error("Username atau password salah."));

    renderWithAuth(
      { isLoading: false, isAuthenticated: false },
      { initialEntries: ["/admin/login"] },
    );

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "salah" } });
    fireEvent.click(screen.getByRole("button", { name: /^masuk$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Username atau password salah.");
  });

  it("disables the submit button while login is in progress", async () => {
    let resolveLogin: (() => void) | undefined;
    loginMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveLogin = resolve;
        }),
    );

    renderWithAuth(
      { isLoading: false, isAuthenticated: false },
      { initialEntries: ["/admin/login"] },
    );

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "rahasia" } });
    fireEvent.click(screen.getByRole("button", { name: /^masuk$/i }));

    expect(await screen.findByRole("button", { name: /memproses/i })).toBeDisabled();

    resolveLogin?.();
  });

  it("restores the original protected destination after login", async () => {
    loginMock.mockImplementationOnce(() => {
      try {
        authState.isAuthenticated = true;
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
      return Promise.resolve();
    });

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/admin/login",
            state: {
              from: {
                pathname: "/admin/permohonan/antrian",
                search: "?page=3&search=Siti",
                hash: "#hasil",
              },
            },
          },
        ]}
      >
        <LocationProbe />
        <Suspense fallback={<div>Memuat...</div>}>
          <AppRoutes />
        </Suspense>
      </MemoryRouter>,
    );

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "rahasia" } });
    fireEvent.click(screen.getByRole("button", { name: /^masuk$/i }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Daftar Permohonan" })).toBeInTheDocument();
    });
    expect(screen.getByTestId("location-probe")).toHaveTextContent(
      "/admin/permohonan/antrian?page=3&search=Siti#hasil",
    );
  });

  it("preserves query and hash when ProtectedRoute sends an admin to login", async () => {
    loginMock.mockImplementationOnce(() => {
      try {
        authState.isAuthenticated = true;
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
      return Promise.resolve();
    });

    render(
      <MemoryRouter initialEntries={["/admin/permohonan/antrian?page=3&search=Siti#hasil"]}>
        <LocationProbe />
        <Suspense fallback={<div>Memuat...</div>}>
          <AppRoutes />
        </Suspense>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: /masuk ke dashboard ppid/i }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "rahasia" } });
    fireEvent.click(screen.getByRole("button", { name: /^masuk$/i }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Daftar Permohonan" })).toBeInTheDocument();
    });
    expect(screen.getByTestId("location-probe")).toHaveTextContent(
      "/admin/permohonan/antrian?page=3&search=Siti#hasil",
    );
  });

  it("renders the protected application detail route for authenticated admins", async () => {
    renderWithAuth(
      { isLoading: false, isAuthenticated: true },
      { initialEntries: ["/admin/permohonan/42"] },
    );

    expect(await screen.findByRole("heading", { name: "Detail Permohonan" })).toBeInTheDocument();
  });

  it("renders the protected objection detail route for authenticated admins", async () => {
    renderWithAuth(
      { isLoading: false, isAuthenticated: true },
      { initialEntries: ["/admin/keberatan/9"] },
    );

    expect(await screen.findByRole("heading", { name: "Detail Keberatan" })).toBeInTheDocument();
  });
});
