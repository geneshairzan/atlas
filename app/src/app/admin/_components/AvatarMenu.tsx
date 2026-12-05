"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Props = { initial: string; name: string; email: string; admin: boolean; username?: string | null };

/** Top-right account menu: initial in a circle, opens settings / admin / sign out. */
export function AvatarMenu({ initial, name, email, admin, username }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="dn-avatar" ref={ref}>
      <button
        type="button"
        className="dn-avatar__btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        title={username ? `@${username} · ${email}` : email}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{initial}</span>
      </button>
      {open && (
        <div className="dn-avatar__menu" role="menu">
          <div className="dn-avatar__who">
            <strong>{name}</strong>
            {username && <span>@{username}</span>}
            <span>{email}</span>
          </div>
          <Link href="/account" role="menuitem" onClick={() => setOpen(false)}>Account &amp; keys</Link>
          {admin && <Link href="/admin" role="menuitem" onClick={() => setOpen(false)}>Admin</Link>}
          <form action="/logout" method="post">
            <button type="submit" role="menuitem" className="dn-avatar__signout">Sign out</button>
          </form>
        </div>
      )}
    </div>
  );
}
