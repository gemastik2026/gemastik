import { Suspense } from "react"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, Outlet } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AppRoutes } from "@/main"

type AuthState = {
  isAuthenticated: boolean
  isLoading: boolean
}

const authState: AuthState = {
  isAuthenticated: false,
  isLoading: false,
}

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.isAuthenticated ? { id: 1, username: "admin", full_name: "Admin" } : null,
    isAuthenticated: authState.isAuthenticated,
    isLoading: authState.isLoading,
    login: vi.fn(),
    logout: vi.fn(),
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}))

vi.mock("@/layouts/LayoutSidebar", () => ({
  default: function LayoutSidebarMock() {
    return <Outlet />
  },
}))

vi.mock("@/pages/admin/AdminDashboardPage", () => ({
  default: function AdminDashboardPageMock() {
    return <h1>Dashboard PPID</h1>
  },
}))

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api")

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
        })
      }

      return Promise.resolve([])
    }),
  }
})

function renderWithAuth(
  nextAuthState: AuthState,
  { initialEntries }: { initialEntries: string[] },
) {
  authState.isAuthenticated = nextAuthState.isAuthenticated
  authState.isLoading = nextAuthState.isLoading

  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <Suspense fallback={<div>Memuat...</div>}>
        <AppRoutes />
      </Suspense>
    </MemoryRouter>,
  )
}

describe("route redirects", () => {
  beforeEach(() => {
    authState.isAuthenticated = false
    authState.isLoading = false
  })

  it("sends an authenticated root visitor to /admin", async () => {
    renderWithAuth({ isLoading: false, isAuthenticated: true }, { initialEntries: ["/"] })

    expect(await screen.findByRole("heading", { name: /dashboard|beranda/i })).toBeInTheDocument()
  })

  it("sends an unauthenticated root visitor to /admin/login", async () => {
    renderWithAuth({ isLoading: false, isAuthenticated: false }, { initialEntries: ["/"] })

    expect(await screen.findByRole("heading", { name: /masuk/i })).toBeInTheDocument()
  })

  it("does not render a public page for a former public path", async () => {
    renderWithAuth({ isLoading: false, isAuthenticated: false }, { initialEntries: ["/permohonan"] })

    expect(await screen.findByRole("heading", { name: /masuk/i })).toBeInTheDocument()
    expect(screen.queryByText(/ajukan permohonan informasi/i)).not.toBeInTheDocument()
  })

  it("does not show a misleading public return link on the login page", async () => {
    renderWithAuth({ isLoading: false, isAuthenticated: false }, { initialEntries: ["/admin/login"] })

    expect(await screen.findByRole("heading", { name: /masuk/i })).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /kembali ke beranda/i })).not.toBeInTheDocument()
  })
})
