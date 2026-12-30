import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LoginScreen } from "./Login";

const links = { docsUrl: "https://docs.example/", helpUrl: "https://help.example/" };

describe("LoginScreen", () => {
  it("sends the password once and blocks a second submit while it is checked", async () => {
    let finish!: () => void;
    const onSignIn = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<LoginScreen {...links} onSignIn={onSignIn} />);
    const input = screen.getByLabelText("Admin Password");
    fireEvent.change(input, { target: { value: "sietch" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.submit(input.closest("form")!);
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(onSignIn).toHaveBeenCalledWith("sietch");
    expect(screen.getByRole("button", { name: /Signing In/ })).toBeDisabled();
    await act(async () => { finish(); });
    expect(screen.getByRole("button", { name: "Sign In" })).toBeEnabled();
  });

  it("asks for a password instead of sending an empty one", () => {
    const onSignIn = vi.fn();
    render(<LoginScreen {...links} onSignIn={onSignIn} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    expect(onSignIn).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the admin password.");
  });

  it("shows a server error before the expired-session note", () => {
    const { rerender } = render(<LoginScreen {...links} onSignIn={vi.fn()} expired />);
    expect(screen.getByRole("alert")).toHaveTextContent("Your browser login session expired.");
    rerender(<LoginScreen {...links} onSignIn={vi.fn()} error="Invalid password" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid password");
  });

  it("can show and hide the password", () => {
    render(<LoginScreen {...links} onSignIn={vi.fn()} />);
    expect(screen.getByLabelText("Admin Password")).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show Password" }));
    expect(screen.getByLabelText("Admin Password")).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide Password" }));
    expect(screen.getByLabelText("Admin Password")).toHaveAttribute("type", "password");
  });

  it("keeps the card without a form field while the Console opens", () => {
    const { rerender } = render(<LoginScreen {...links} onSignIn={vi.fn()} opening />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading Console");
    expect(screen.getByText("Loading Console")).toHaveClass("loading-dots");
    expect(screen.queryByText("Welcome Back")).toBeNull();
    rerender(<LoginScreen {...links} onSignIn={vi.fn()} opening welcome />);
    expect(screen.getByText("Welcome Back")).toBeInTheDocument();
    expect(screen.queryByLabelText("Admin Password")).toBeNull();
  });

  it("keeps the branded login free of external navigation", () => {
    render(<LoginScreen {...links} onSignIn={vi.fn()} version="v1.0.0" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("v1.0.0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign In" })).toBeEnabled();
  });

  it("shows no password field before the session state is known", () => {
    render(<LoginScreen {...links} onSignIn={vi.fn()} checking />);
    expect(screen.queryByLabelText("Admin Password")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Checking Your Session");
  });
});
