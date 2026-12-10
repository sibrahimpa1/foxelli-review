"use client";
import { useSearchParams } from "next/navigation";

export default function LoginForm() {
  const sp = useSearchParams();
  const next = sp.get("next") ?? "/";
  const error = sp.get("error") === "1";
  return (
    <form method="post" action="/api/login">
      <h1>Private build</h1>
      <p className="muted small">These episodes are internal material. Enter the password you were sent.</p>
      <label htmlFor="pw" className="label">Password</label>
      <input id="pw" name="password" type="password" autoComplete="current-password" required autoFocus aria-invalid={error || undefined} aria-describedby="pw-err" />
      <input type="hidden" name="next" value={next} />
      <p id="pw-err" className="err" role="status">{error ? "That password did not work." : ""}</p>
      <button type="submit" className="btn btn--primary">Open</button>
    </form>
  );
}
