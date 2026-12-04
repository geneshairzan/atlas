/**
 * Registers dnotes in SENTRA (idempotent). Needs SENTRA_URL, SENTRA_API_KEY (admin `snt_...` token), APP_URL.
 * - Service `SENTRA_CLIENT_ID` (default "dnotes"): public PKCE client
 * - Redirect URIs: APP_URL/auth/callback and APP_URL/ (post-logout); existing URIs are kept
 * - Permissions: workspace:create, platform:admin
 * - Roles: member (default for new sign-ins, grants workspace:create), admin (both)
 * Usage: npm run sentra:setup
 *        SENTRA_MEMBER_CAN_CREATE=0 npm run sentra:setup   default role cannot create workspaces
 */
import "dotenv/config";
import { adminFetch, sentraConfig } from "../src/lib/sentra-admin";

type Svc = { id: string; serviceId: string; redirectUris: string[] };
type Detail = {
  service: Svc & { isActive: boolean; isConfidential: boolean };
  roles: { id: string; name: string; isDefault: boolean; permissionIds: string[] }[];
  permissions: { id: string; name: string }[];
};

const PERMS = [
  { name: "workspace:create", description: "dnotes: create workspaces" },
  { name: "platform:admin", description: "dnotes: platform admin page" },
];

async function main() {
  const c = sentraConfig();
  if (!c.url || !c.apiKey) throw new Error("Set SENTRA_URL and SENTRA_API_KEY first.");
  const memberCanCreate = process.env.SENTRA_MEMBER_CAN_CREATE !== "0";
  const wanted = [c.redirectUri, c.postLogoutRedirectUri];

  const { services } = await adminFetch<{ services: Svc[] }>("/api/admin/services");
  let svc = services.find((s) => s.serviceId === c.clientId);
  if (!svc) {
    const res = await adminFetch<{ service: Svc }>("/api/admin/services", {
      method: "POST",
      body: JSON.stringify({ serviceId: c.clientId, name: "dnotes", description: "Knowledge workspaces maintained through an API", redirectUris: wanted, isConfidential: false }),
    });
    svc = res.service;
    console.log(`created service  ${c.clientId}`);
  } else {
    const merged = Array.from(new Set([...svc.redirectUris, ...wanted]));
    if (merged.length !== svc.redirectUris.length) {
      await adminFetch(`/api/admin/services/${svc.id}`, { method: "PATCH", body: JSON.stringify({ redirectUris: merged }) });
      console.log(`updated redirect URIs  ${merged.join(", ")}`);
    } else console.log(`service exists   ${c.clientId}`);
  }

  const load = () => adminFetch<Detail>(`/api/admin/services/${svc!.id}`);
  let d = await load();
  if (d.service.isConfidential) console.warn("warning: service is confidential; dnotes signs in as a public PKCE client. Use secretAction make_public in SENTRA.");
  if (!d.service.isActive) console.warn("warning: service is disabled in SENTRA; sign-in will fail.");

  for (const p of PERMS) {
    if (!d.permissions.some((x) => x.name === p.name)) {
      await adminFetch(`/api/admin/services/${svc.id}/permissions`, { method: "POST", body: JSON.stringify(p) });
      console.log(`created permission  ${p.name}`);
    }
  }
  d = await load();
  const permId = (n: string) => d.permissions.find((p) => p.name === n)!.id;

  const roles = [
    { name: "member", description: "dnotes user", isDefault: true, permissionIds: memberCanCreate ? [permId("workspace:create")] : [] },
    { name: "admin", description: "dnotes platform admin", isDefault: false, permissionIds: [permId("workspace:create"), permId("platform:admin")] },
  ];
  for (const r of roles) {
    const existing = d.roles.find((x) => x.name === r.name);
    if (!existing) {
      await adminFetch(`/api/admin/services/${svc.id}/roles`, { method: "POST", body: JSON.stringify(r) });
      console.log(`created role  ${r.name}${r.isDefault ? " (default)" : ""}`);
    } else {
      const same = existing.isDefault === r.isDefault && [...existing.permissionIds].sort().join() === [...r.permissionIds].sort().join();
      if (!same) {
        await adminFetch(`/api/admin/services/${svc.id}/roles/${existing.id}`, { method: "PATCH", body: JSON.stringify({ isDefault: r.isDefault, permissionIds: r.permissionIds }) });
        console.log(`updated role  ${r.name}`);
      }
    }
  }
  console.log(`done. Sign-in: ${c.appUrl}/login  (SENTRA ${c.url}, client_id ${c.clientId})`);
  console.log(`To make someone a dnotes platform admin: give them role "admin" in the ${c.clientId} service in SENTRA.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
