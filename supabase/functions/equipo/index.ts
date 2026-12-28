// Empleados de South Tennis: crea usuarios y cambia contraseñas desde el sistema (Ajustes → Equipo).
// Solo responde a un administrador activo (tabla "equipo", ver supabase/arreglos_1_antes.sql).
//
// Instalar: Supabase → Edge Functions → crear función con el nombre exacto  equipo  , pegar esto y
// APAGAR "Verify JWT" (la función revisa la sesión ella misma). No necesita secretos.

const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMINIO = "southtennis.co"; // igual que en sesion.js
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resp = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function esAdmin(req: Request) {
  const token = req.headers.get("Authorization") || "";
  const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: KEY, Authorization: token } });
  if (!u.ok) return false;
  const { id } = await u.json();
  if (!id) return false;
  const r = await fetch(`${SB}/rest/v1/equipo?id=eq.${id}&activo=eq.true&permiso=eq.administrador&select=id`, { headers: H });
  return r.ok && (await r.json()).length === 1;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resp(405, { error: "Método no permitido" });
  try {
    if (!await esAdmin(req)) return resp(403, { error: "Solo el administrador puede manejar el equipo" });
    const b = await req.json();
    const clave = String(b.clave || "");
    if (clave.length < 8) return resp(400, { error: "La contraseña debe tener al menos 8 caracteres" });

    if (b.accion === "crear") {
      const usuario = String(b.usuario || "").trim().toLowerCase();
      const permiso = b.permiso === "administrador" ? "administrador" : "vendedor";
      if (!/^[a-z0-9._-]{3,30}$/.test(usuario)) return resp(400, { error: "Usuario: 3 a 30 letras o números, sin espacios" });
      const r = await fetch(`${SB}/auth/v1/admin/users`, {
        method: "POST", headers: H,
        body: JSON.stringify({ email: `${usuario}@${DOMINIO}`, password: clave, email_confirm: true }),
      });
      const u = await r.json();
      if (!r.ok) return resp(400, { error: r.status === 422 ? "Ese usuario ya existe o la contraseña es muy débil" : u.msg || "No se pudo crear" });
      const e = await fetch(`${SB}/rest/v1/equipo`, { method: "POST", headers: H, body: JSON.stringify({ id: u.id, usuario, permiso }) });
      if (!e.ok) { // que no quede un usuario a medias
        await fetch(`${SB}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: H });
        return resp(400, { error: "No se pudo agregar al equipo" });
      }
      return resp(200, { ok: true });
    }

    if (b.accion === "clave") {
      const id = String(b.id || "");
      if (!/^[0-9a-f-]{36}$/.test(id)) return resp(400, { error: "Usuario no válido" });
      const m = await fetch(`${SB}/rest/v1/equipo?id=eq.${id}&select=id`, { headers: H });
      if (!m.ok || !(await m.json()).length) return resp(400, { error: "Ese usuario no es del equipo" });
      const r = await fetch(`${SB}/auth/v1/admin/users/${id}`, { method: "PUT", headers: H, body: JSON.stringify({ password: clave }) });
      return r.ok ? resp(200, { ok: true }) : resp(400, { error: "No se pudo cambiar la contraseña" });
    }
    return resp(400, { error: "Acción desconocida" });
  } catch (e) {
    console.error(e);
    return resp(500, { error: "Error interno" });
  }
});
