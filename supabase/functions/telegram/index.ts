// Bot de Telegram de South Tennis: avisa cada movimiento del sistema de gestión (index.html).
//
// Flujo:
//   1. Alguien registra algo en el sistema (venta, gasto, pedido, crédito, inventario...).
//   2. telegram.sql guarda el cambio en la tabla bot_eventos y llama esta función con {evento: id}.
//   3. La función arma el mensaje y lo manda al Telegram. Si el movimiento de caja tiene
//      comprobante (foto subida al bucket "comprobantes"), lo manda como foto.
//   4. Cada movimiento de caja trae el saldo actualizado (efectivo y banco), calculado igual que
//      saldoDe() del sistema: saldo base de config + movimientos de caja posteriores.
//
// Comandos en Telegram:  /caja  (saldo y resumen de hoy)   /start  (muestra el chat id)
//   /novedades  /quitar_N  /renovar_N  (fotos bajo pedido de la tienda web, ver novedades.sql)
// Una FOTO con texto "Nombre · tallas" se publica 10 días en la tienda (sección Novedades bajo pedido).
//
// Secretos (Supabase > Edge Functions > Secrets):
//   TG_TOKEN    token que da @BotFather
//   TG_SECRET   clave inventada, solo letras, números, _ y - (mínimo 20 caracteres)
//   TG_CHAT     chat id que recibe los avisos (el bot lo dice al escribirle /start).
//               Para varios, sepáralos con coma: 123456,789012
// La función debe tener "Verify JWT" APAGADO (Telegram y la base de datos no mandan token).
//
// Lo que debe quedar IGUAL al sistema (index.html): SALIDAS y saldoDe/enBase/parseFecha.

const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG = Deno.env.get("TG_TOKEN") || "";
const SECRET = Deno.env.get("TG_SECRET") || "";
const CHATS = (Deno.env.get("TG_CHAT") || "").split(",").map((s) => s.trim()).filter(Boolean);
const FN_URL = SB + "/functions/v1/telegram";
const TZ = "America/Bogota";

// ===== Igual que el sistema =====
const SALIDAS = ["Gasto", "Retiro socio", "Pago proveedor", "Devolución", "Traslado salida", "Ajuste faltante"];
const esSalida = (r: Row) => SALIDAS.includes(r.tipo);

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const fm = (n: unknown) => "$" + Math.round(Number(n) || 0).toLocaleString("es-CO");
const h = (s: unknown) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const hoyCO = () => new Date().toLocaleDateString("es-CO", { timeZone: TZ }); // d/m/aaaa, igual que hoy() del sistema
const horaCO = () => new Date().toLocaleTimeString("es-CO", { timeZone: TZ, hour: "numeric", minute: "2-digit" });

function parseFecha(f: string): Date | null {
  if (!f) return null;
  if (f.includes("-") && f.length === 10) return new Date(f + "T00:00:00");
  const p = f.split("/");
  if (p.length === 3) return new Date(`${p[2]}-${p[1].padStart(2, "0")}-${p[0].padStart(2, "0")}T00:00:00`);
  const d = new Date(f);
  return isNaN(+d) ? null : d;
}
function enBase(r: Row, cfg: Row) {
  if (cfg.saldo_hasta_id != null) return r.id <= cfg.saldo_hasta_id;
  const fb = cfg.fecha_saldo ? parseFecha(cfg.fecha_saldo) : null;
  if (!fb) return false;
  const fmv = parseFecha(r.fecha);
  return !!fmv && fmv <= fb;
}

// ===== Supabase y Telegram =====
async function sb(path: string, method = "GET", body?: unknown, prefer = ""): Promise<Row[] | null> {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json",
      Prefer: prefer || (method === "GET" ? "" : "return=minimal"),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${method} ${path.split("?")[0]}: ${r.status} ${await r.text()}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
async function tg(method: string, body: Row) {
  const r = await fetch(`https://api.telegram.org/bot${TG}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) console.error("telegram", method, JSON.stringify(j));
  return j;
}
const decir = (chat: number | string, text: string) =>
  tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });
async function avisar(text: string, foto = "") {
  for (const chat of CHATS) {
    if (foto) {
      const j = await tg("sendPhoto", { chat_id: chat, photo: foto, caption: text.slice(0, 1024), parse_mode: "HTML" });
      if (j.ok) continue;
      text += "\n\n⚠️ No se pudo adjuntar la foto del comprobante.";
    }
    await decir(chat, text);
  }
}
async function iguales(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const chatPermitido = (id: number | string) => CHATS.includes(String(id));

// Enlace temporal (24 h) a la foto del comprobante, para que Telegram la descargue
async function urlComprobante(path: string) {
  if (!path) return "";
  const ruta = String(path).replace(/^comprobantes\//, "").split("/").map(encodeURIComponent).join("/");
  const r = await fetch(`${SB}/storage/v1/object/sign/comprobantes/${ruta}`, {
    method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: 86400 }),
  });
  if (!r.ok) { console.error("firmar comprobante", r.status, await r.text()); return ""; }
  return SB + "/storage/v1" + (await r.json()).signedURL;
}

// ===== Saldo de caja (igual que saldoDe del sistema) =====
async function saldo() {
  const cfg = (await sb("config?limit=1") || [])[0] || {};
  const caja = await sb("caja?select=id,fecha,tipo,monto,forma_pago&order=id.asc") || [];
  let ef = Number(cfg.saldo_efectivo) || 0, ban = Number(cfg.saldo_banco) || 0;
  const porForma: Record<string, number> = {};
  for (const r of caja) {
    if (enBase(r, cfg)) continue;
    const fp = r.forma_pago || "Efectivo";
    const v = (esSalida(r) ? -1 : 1) * (Number(r.monto) || 0);
    if (fp === "Efectivo") ef += v; else { ban += v; porForma[fp] = (porForma[fp] || 0) + v; }
  }
  return { ef, ban, total: ef + ban, porForma, caja, cfg };
}
const textoSaldo = (s: { ef: number; ban: number; total: number }) =>
  `\n\n💰 <b>Caja ahora</b>\n💵 Efectivo: <b>${fm(s.ef)}</b>\n🏦 Transferencia/banco: <b>${fm(s.ban)}</b>\n🟰 Total: <b>${fm(s.total)}</b>`;

// ===== Mensajes por tabla =====
const MAX_DETALLE = 6; // con más filas en un solo cambio (cierre de mes, limpiar caja...) se manda un resumen
const ref = (r: Row) => `${h(r.ref ?? r.referencia ?? r.nombre ?? "")}${r.talla != null ? " T" + h(r.talla) : ""}`;
const cambio = (o: Row, n: Row, campo: string) => String(o?.[campo] ?? "") !== String(n?.[campo] ?? "");
type Fila = { o?: Row; n?: Row };

function lineaCaja(r: Row) {
  const sale = esSalida(r);
  const ico = r.tipo?.startsWith("Traslado") ? "🔄" : sale ? "🔴" : "🟢";
  return `${ico} <b>${h(r.tipo)}</b> · ${fm(r.monto)} · ${h(r.forma_pago || "Efectivo")}\n${h(r.descripcion || "")}`;
}

async function msgCaja(op: string, filas: Fila[], quien: string) {
  let foto = "";
  let cuerpo = "";
  if (op === "INSERT") {
    const rs = filas.map((f) => f.n!).filter((r) => r.tipo !== "Traslado salida"); // el traslado se avisa una vez, con la entrada
    if (!rs.length) return null;
    if (rs.length > MAX_DETALLE) {
      cuerpo = `📥 Se registraron <b>${rs.length}</b> movimientos de caja.`;
    } else if (rs.length === 1 && rs[0].tipo === "Traslado entrada") {
      const r = rs[0];
      const desde = r.forma_pago === "Efectivo" ? "banco" : "efectivo";
      cuerpo = `🔄 <b>Traslado</b> · ${fm(r.monto)}\nDe ${desde} a ${h(r.forma_pago)}\n${h(r.descripcion || "")}`;
    } else {
      cuerpo = rs.map(lineaCaja).join("\n\n");
      if (rs.length === 1 && rs[0].comprobante) foto = await urlComprobante(rs[0].comprobante);
      else if (rs.length === 1 && rs[0].forma_pago && rs[0].forma_pago !== "Efectivo") cuerpo += "\n⚠️ Sin comprobante adjunto";
    }
  } else if (op === "DELETE") {
    const rs = filas.map((f) => f.o!);
    cuerpo = rs.length > MAX_DETALLE
      ? `🧹 Se borraron <b>${rs.length}</b> movimientos de caja (cierre de mes o limpieza).`
      : "🗑 <b>Movimiento de caja borrado</b>\n" + rs.map(lineaCaja).join("\n\n");
  } else {
    const rs = filas.filter((f) => ["monto", "forma_pago", "tipo", "descripcion"].some((c) => cambio(f.o!, f.n!, c)));
    if (!rs.length) return null;
    cuerpo = "✏️ <b>Movimiento de caja editado</b>\n" + rs.map((f) => `Antes: ${lineaCaja(f.o!)}\nAhora: ${lineaCaja(f.n!)}`).join("\n\n");
  }
  return { texto: cuerpo + pie(quien) + textoSaldo(await saldo()), foto };
}

function pie(quien: string) {
  return `\n👤 ${h(quien || "sistema")} · ${horaCO()}`;
}

function resumenMasivo(tabla: string, op: string, n: number) {
  const nombre: Record<string, string> = {
    ventas: "ventas", inventario: "productos del inventario", pedidos: "pedidos", creditos: "créditos",
    pedidos_proveedor: "pedidos a proveedor", aliados: "zapatos de bodegas aliadas", movimientos_inv: "movimientos de inventario",
    nomina: "registros de nómina", socios: "socios",
  };
  const verbo = op === "INSERT" ? "Se agregaron" : op === "DELETE" ? "Se borraron" : "Se modificaron";
  return `📋 ${verbo} <b>${n}</b> ${nombre[tabla] || tabla}.`;
}

// Devuelve el texto del aviso, o null si ese cambio no merece aviso
function msgOtro(tabla: string, op: string, filas: Fila[]): string | null {
  const ins = op === "INSERT", del = op === "DELETE";
  // En cambios grandes solo se cuentan (el cierre de mes borra ventas, la carga masiva de fotos agrega aliados...)
  if ((ins || del) && filas.length > MAX_DETALLE && tabla !== "config") return resumenMasivo(tabla, op, filas.length);

  const partes: string[] = [];
  for (const { o, n } of filas) {
    let t = "";
    switch (tabla) {
      case "ventas":
        // la venta ya se avisa con su movimiento de caja (o con el crédito); aquí solo las anulaciones
        if (del) t = `❌ <b>Venta anulada</b>\n${h(o!.cliente)} — ${ref(o!)}${o!.cant > 1 ? " ×" + o!.cant : ""}\n${fm(o!.total)} · ${h(o!.forma_pago)}`;
        break;
      case "movimientos_inv": {
        const m = n!;
        if (!ins || /^(Venta a |Crédito a |Reversión)/.test(m.motivo || "")) break;
        const d = Number(m.delta) || 0;
        t = `📦 <b>Inventario</b> · ${ref(m)} <b>${d > 0 ? "+" : ""}${d}</b> → quedan ${m.stock_final ?? "?"}\n${h(m.motivo || "")}`;
        break;
      }
      case "inventario":
        if (ins) t = `🆕 <b>Producto nuevo</b> · ${ref(n!)} (${h(n!.genero || "")})\n${n!.cant ?? 0} pares · precio ${fm(n!.precio)} · costo ${fm(n!.pc)}`;
        else if (del) t = `🗑 <b>Producto eliminado</b> · ${ref(o!)}\nTenía ${o!.cant ?? 0} pares`;
        else {
          const cs: string[] = [];
          if (cambio(o!, n!, "precio")) cs.push(`precio ${fm(o!.precio)} → ${fm(n!.precio)}`);
          if (cambio(o!, n!, "pc")) cs.push(`costo ${fm(o!.pc)} → ${fm(n!.pc)}`);
          if (cambio(o!, n!, "nombre")) cs.push(`nombre ${h(o!.nombre)} → ${h(n!.nombre)}`);
          if (cambio(o!, n!, "talla")) cs.push(`talla ${h(o!.talla)} → ${h(n!.talla)}`);
          if (cs.length) t = `✏️ <b>Producto editado</b> · ${ref(n!)}\n${cs.join("\n")}`;
        }
        break;
      case "pedidos":
        if (ins) t = `📝 <b>Pedido nuevo</b>\n${h(n!.cliente)}${n!.telefono ? " (" + h(n!.telefono) + ")" : ""} — ${ref(n!)}\nPrecio ${fm(n!.precio)} · abono ${fm(n!.abono)} · llega ${h(n!.llegada || "")}`;
        else if (del) t = `🗑 <b>Pedido borrado</b>\n${h(o!.cliente)} — ${ref(o!)} · ${fm(o!.precio)}`;
        else if (cambio(o!, n!, "estado")) t = `${n!.estado === "Completado" ? "✅" : "🔁"} <b>Pedido ${h(n!.estado)}</b>\n${h(n!.cliente)} — ${ref(n!)} · ${fm(n!.precio)}`;
        break;
      case "creditos":
        if (ins) t = `🤝 <b>Crédito nuevo</b>\n${h(n!.cliente)}${n!.telefono ? " (" + h(n!.telefono) + ")" : ""} — ${ref(n!)}${n!.cant > 1 ? " ×" + n!.cant : ""}\nTotal ${fm(n!.precio_total)} · abono ${fm(n!.abono_inicial)} · debe <b>${fm(n!.saldo)}</b>\n${n!.num_cuotas || 0} cuotas de ${fm(n!.valor_cuota)}`;
        else if (del) t = `🗑 <b>Crédito borrado</b>\n${h(o!.cliente)} — ${ref(o!)} · debía ${fm(o!.saldo)}`;
        else if (cambio(o!, n!, "saldo") || cambio(o!, n!, "estado"))
          t = `${n!.estado === "Pagado" ? "✅ <b>Crédito pagado</b>" : n!.estado === "Devuelto" ? "↩️ <b>Crédito devuelto</b>" : "🤝 <b>Crédito actualizado</b>"}\n${h(n!.cliente)} — ${ref(n!)}\nDebe: <b>${fm(n!.saldo)}</b>${n!.num_cuotas ? ` · cuotas ${n!.cuotas_pagadas || 0}/${n!.num_cuotas}` : ""}`;
        break;
      case "pedidos_proveedor":
        if (ins) t = `🚚 <b>Pedido a proveedor</b>${n!.proveedor ? " · " + h(n!.proveedor) : ""}\n${ref(n!)} ×${n!.cant} · ${fm(n!.total)}\nEntrega: ${h(n!.fecha_entrega || "")}`;
        else if (del) t = `🗑 <b>Pedido a proveedor borrado</b>\n${ref(o!)} ×${o!.cant} · ${fm(o!.total)}`;
        else if (cambio(o!, n!, "estado")) t = `📥 <b>Pedido a proveedor: ${h(n!.estado)}</b>\n${ref(n!)} ×${n!.cant} · ${fm(n!.total)}`;
        break;
      case "aliados":
        if (ins) t = `🏬 <b>Bodega aliada</b> · nuevo ${ref(n!)} (${h(n!.bodega)}) · ${fm(n!.precio)}`;
        else if (del) t = `🗑 <b>Bodega aliada</b> · quitado ${ref(o!)} (${h(o!.bodega)})`;
        else if (cambio(o!, n!, "activo")) t = `🏬 <b>Bodega aliada</b> · ${ref(n!)} ${n!.activo ? "disponible otra vez" : "ya no está disponible"}`;
        break;
      case "nomina":
        if (ins) t = `👷 <b>Nómina registrada</b> · ${h(n!.empleado)}\n${h(n!.periodo_inicio || "")} a ${h(n!.periodo_fin || "")} · total ${fm(n!.total)}`;
        else if (del) t = `🗑 <b>Nómina borrada</b> · ${h(o!.empleado)} · ${fm(o!.total)}`;
        else if (cambio(o!, n!, "estado")) t = `👷 <b>Nómina ${h(n!.estado)}</b> · ${h(n!.empleado)} · ${fm(n!.total)}`;
        break;
      case "socios":
        if (ins) t = `🤝 <b>Socio nuevo</b> · ${h(n!.nombre)}\nAporte: efectivo ${fm(n!.aporte_efectivo)} · inventario ${fm(n!.aporte_inventario)}`;
        else if (del) t = `🗑 <b>Socio eliminado</b> · ${h(o!.nombre)}`;
        break;
      case "cierres_mes":
        if (ins) {
          const r = n!.resumen || {};
          t = `📊 <b>Cierre de mes: ${h(n!.mes)}</b>\nVentas ${fm(n!.total_ventas)} (${n!.total_pares || 0} pares)\nGastos ${fm(n!.total_gastos)}\nUtilidad bruta ${fm(n!.utilidad_bruta)}\nUtilidad neta <b>${fm(n!.utilidad_neta)}</b>\nComisiones ${fm(n!.total_comisiones)}\nCaja final: efectivo ${fm(r.saldo_efectivo)} · banco ${fm(r.saldo_banco)}`;
        } else if (del) t = `🗑 <b>Cierre de mes borrado</b> · ${h(o!.mes)}`;
        break;
      case "config": {
        if (op !== "UPDATE") break;
        const cs: string[] = [];
        if (cambio(o!, n!, "saldo_efectivo") || cambio(o!, n!, "saldo_banco"))
          cs.push(`⚖️ <b>Saldo base de caja actualizado</b>\nEfectivo ${fm(n!.saldo_efectivo)} · banco ${fm(n!.saldo_banco)}`);
        if (cambio(o!, n!, "deuda_proveedor"))
          cs.push(`🧾 <b>Deuda con proveedor</b>: ${fm(o!.deuda_proveedor)} → <b>${fm(n!.deuda_proveedor)}</b>`);
        t = cs.join("\n\n");
        break;
      }
    }
    if (t) partes.push(t);
  }
  return partes.length ? partes.join("\n\n") : null;
}

// ===== Pedidos de la tienda web (tienda.html, tienda.sql) =====
const telWa = (t: string) => "https://wa.me/57" + String(t || "").replace(/[^0-9]/g, "").slice(-10);
async function msgWeb(op: string, { o, n }: Fila, quien: string) {
  if (op === "INSERT") {
    const p = n!;
    const items = (p.items || []).map((i: Row) =>
      `• ${h(i.nombre)} T${h(i.talla)}${i.qty > 1 ? " ×" + i.qty : ""} — ${fm(i.precio * i.qty)}` +
      (i.tipo === "pedido" ? " · <b>BAJO PEDIDO</b>" : Number(i.stock_ahora) > 0 ? " · hay " + i.stock_ahora : " · ⚠️ sin stock propio (revisar bodegas aliadas)")
    ).join("\n");
    const lugar = p.entrega === "Recoger en tienda" ? "Recoge en tienda" : `${h(p.entrega)}: ${h(p.direccion || "")}${p.entrega === "Envío nacional" ? ", " + h(p.ciudad || "") : ""}`;
    const texto = `🛒 <b>PEDIDO WEB ${h(p.codigo)}</b>\n${h(p.cliente)} · <a href="${telWa(p.telefono)}">${h(p.telefono)}</a>\n\n${items}\n\n` +
      `Subtotal ${fm(p.subtotal)}${p.envio ? " · envío " + fm(p.envio) : ""}\n<b>Total ${fm(p.total)}</b>\n` +
      `💳 ${h(p.pago)}${p.pago === "Transferencia" ? (p.comprobante ? " (comprobante en la foto)" : " ⚠️ sin comprobante") : ""}\n🚚 ${lugar}` +
      (p.notas ? `\n📝 ${h(p.notas)}` : "") +
      `\n\nRevísalo en el sistema → Pedidos web. El pago todavía NO está en caja.`;
    return { texto, foto: p.comprobante ? await urlComprobante(p.comprobante) : "" };
  }
  if (op === "DELETE") return { texto: `🗑 <b>Pedido web borrado</b> · ${h(o!.codigo)} · ${h(o!.cliente)} · ${fm(o!.total)}` + pie(quien), foto: "" };
  if (!cambio(o!, n!, "estado")) return null;
  const ico: Record<string, string> = { Confirmado: "✅", Enviado: "🚚", Entregado: "📦", Cancelado: "❌" };
  return { texto: `${ico[n!.estado] || "🔁"} <b>Pedido web ${h(n!.codigo)}: ${h(n!.estado)}</b>\n${h(n!.cliente)} · ${fm(n!.total)}` + pie(quien), foto: "" };
}

// ===== Procesar un evento de bot_eventos =====
async function procesarEvento(id: number) {
  // Se marca como enviado ANTES de mandar, así un mismo evento nunca sale dos veces
  const rs = await sb(`bot_eventos?id=eq.${id}&enviado=is.null`, "PATCH", { enviado: new Date().toISOString() }, "return=representation");
  const ev = rs && rs[0];
  if (!ev) return;
  const filas: Fila[] = ev.filas || [];
  if (!filas.length) return;
  if (ev.tabla === "caja") {
    const m = await msgCaja(ev.op, filas, ev.usuario);
    if (m) await avisar(m.texto, m.foto);
    return;
  }
  if (ev.tabla === "consultas_web") {
    if (ev.op !== "INSERT") return;
    for (const f of filas.slice(0, MAX_DETALLE)) {
      const c = f.n!;
      const nombre = String(c.cliente || "").split(" ")[0];
      const resp = `Hola ${nombre}, te escribimos de South Tennis por el zapato que nos consultaste${c.talla ? " en talla " + c.talla : ""}. `;
      const texto = `🔎 <b>CONSULTA BAJO PEDIDO</b>\n${h(c.cliente)} · <a href="${telWa(c.telefono)}">${h(c.telefono)}</a>\n` +
        (c.referencia ? `👟 ${h(c.referencia)}\n` : "") + `📏 Talla: <b>${c.talla ?? "no la dijo"}</b>` +
        (c.notas ? `\n📝 ${h(c.notas)}` : "") +
        `\n\n<a href="${telWa(c.telefono)}?text=${encodeURIComponent(resp)}">👉 Responder por WhatsApp</a>`;
      await avisar(texto, await urlComprobante(c.foto));
    }
    return;
  }
  if (ev.tabla === "pedidos_web") {
    for (const f of filas.slice(0, MAX_DETALLE)) {
      const m = await msgWeb(ev.op, f, ev.usuario);
      if (m) await avisar(m.texto, m.foto);
    }
    return;
  }
  const t = msgOtro(ev.tabla, ev.op, filas);
  if (!t) return;
  const quien = ev.tabla === "movimientos_inv" ? (filas[0].n?.usuario || ev.usuario) : ev.usuario;
  // un cambio en el saldo base cambia la caja: mostrarla
  const conSaldo = ev.tabla === "config" && /Saldo base/.test(t);
  await avisar(t + pie(quien) + (conSaldo ? textoSaldo(await saldo()) : ""));
}

// ===== /caja: saldo y resumen del día =====
async function resumenCaja(chat: number) {
  const s = await saldo();
  const hoy = hoyCO();
  const movs = s.caja.filter((r: Row) => r.fecha === hoy && !String(r.tipo).startsWith("Traslado"));
  let entra = 0, sale = 0;
  const porForma: Record<string, number> = {};
  for (const r of movs) {
    const v = Number(r.monto) || 0;
    if (esSalida(r)) sale += v; else entra += v;
    const fp = r.forma_pago || "Efectivo";
    porForma[fp] = (porForma[fp] || 0) + (esSalida(r) ? -v : v);
  }
  const ventas = movs.filter((r: Row) => r.tipo === "Venta");
  const formas = Object.entries(porForma).map(([k, v]) => `  ${h(k)}: ${fm(v)}`).join("\n");
  let t = `📅 <b>Hoy ${h(hoy)}</b>\n🟢 Entró: ${fm(entra)}${ventas.length ? ` (${ventas.length} pagos de ventas)` : ""}\n🔴 Salió: ${fm(sale)}`;
  if (formas) t += `\nNeto por forma de pago:\n${formas}`;
  const extra = Object.entries(s.porForma).filter(([, v]) => v).map(([k, v]) => `   · ${h(k)}: ${fm(v)}`).join("\n");
  t += textoSaldo(s) + (extra ? "\n" + extra : "");
  return decir(chat, t);
}

// ===== Novedades bajo pedido (novedades.sql): fotos del proveedor que se publican 10 días en la tienda =====
const DIAS_NOV = 10;
const TALLA_MIN = 33, TALLA_MAX = 47;
const esTalla = (n: number) => n >= TALLA_MIN && n <= TALLA_MAX;
const fechaCorta = (iso: string) => new Date(iso).toLocaleDateString("es-CO", { timeZone: TZ, day: "numeric", month: "short" });

// "Jordan 4 negro · 38-42"  "AF1 blanco tallas 36 37 38"  "Samba\n36 al 40"  → { nombre, tallas }
function leerTexto(t: string) {
  const limpio = t.replace(/\s+/g, " ").trim();
  const tallas = new Set<number>();
  const rango = /\b(\d{2})(?:[.,]5)?\s*(?:-|–|a|al|hasta)\s*(\d{2})(?:[.,]5)?\b/gi;
  let primera = -1;
  for (const m of limpio.matchAll(rango)) {
    const a = +m[1], b = +m[2];
    if (!esTalla(a) || !esTalla(b) || b < a) continue;
    for (let x = a; x <= b; x++) tallas.add(x);
    if (primera < 0 || m.index! < primera) primera = m.index!;
  }
  for (const m of limpio.matchAll(/\b(\d{2})(?:[.,]5)?\b/g)) {
    if (!esTalla(+m[1])) continue;
    tallas.add(+m[1]);
    if (primera < 0 || m.index! < primera) primera = m.index!;
  }
  // El nombre es lo que va antes del primer separador (· | salto de línea) o antes de la primera talla
  const sep = t.split(/[·|\n•]/)[0].replace(/\s+/g, " ").trim();
  let nombre = sep && sep.length < limpio.length ? sep : (primera >= 0 ? limpio.slice(0, primera) : limpio);
  nombre = nombre.replace(/\b(tallas?|tlls?|disponibles?|t)\s*:?\s*$/i, "").replace(/[\s·|:,\-–]+$/, "").trim();
  if (!nombre) nombre = limpio.replace(rango, "").replace(/\b\d{2}\b/g, "").replace(/\s+/g, " ").trim();
  return { nombre: nombre.slice(0, 80), tallas: [...tallas].sort((a, b) => a - b) };
}
const textoTallas = (ts: number[]) => {
  if (!ts.length) return "tallas por confirmar";
  const seguido = ts.every((x, i) => i === 0 || x === ts[i - 1] + 1);
  return seguido && ts.length > 2 ? `tallas ${ts[0]} a ${ts[ts.length - 1]}` : "tallas " + ts.join(", ");
};

// Baja la foto de Telegram y la sube al bucket público "novedades"
async function subirFotoNovedad(fileId: string, nombreArchivo: string) {
  const f = await tg("getFile", { file_id: fileId });
  if (!f.ok) throw new Error("Telegram no entregó la foto (si la mandaste como archivo, debe pesar menos de 5 MB)");
  const img = await fetch(`https://api.telegram.org/file/bot${TG}/${f.result.file_path}`);
  if (!img.ok) throw new Error("No pude descargar la foto de Telegram");
  const d = new Date();
  const ruta = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}/${nombreArchivo}.jpg`;
  const up = await fetch(`${SB}/storage/v1/object/novedades/${ruta}`, {
    method: "POST",
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "image/jpeg", "x-upsert": "true" },
    body: await img.arrayBuffer(),
  });
  if (!up.ok) throw new Error(`No pude guardar la foto (${up.status}) ${(await up.text()).slice(0, 120)}`);
  return ruta;
}

// Borra las novedades vencidas hace más de 5 días (filas y fotos), para no llenar el almacenamiento
async function limpiarNovedades() {
  const viejas = await sb(`novedades?select=id,foto&vence=lt.${new Date(Date.now() - 5 * 864e5).toISOString()}&limit=200`) || [];
  if (!viejas.length) return;
  await fetch(`${SB}/storage/v1/object/novedades`, {
    method: "DELETE", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: viejas.map((v) => v.foto) }),
  });
  await sb(`novedades?id=in.(${viejas.map((v) => v.id).join(",")})`, "DELETE");
}

async function recibirFoto(msg: Row, quien: string) {
  const chat = msg.chat.id;
  const caption = String(msg.caption || "").trim();
  const grupo = msg.media_group_id ? "g" + msg.media_group_id : `m${chat}_${msg.message_id}`;
  // Foto suelta sin texto: no sabemos qué es
  if (!caption && !msg.media_group_id) {
    return decir(chat, "📸 Para publicarla en la tienda mándala con el <b>nombre y las tallas</b> en el texto de la foto. Ejemplo:\n<code>Jordan 4 negro · 38-42</code>");
  }
  const fileId = msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id;
  const ruta = await subirFotoNovedad(fileId, `${chat}_${msg.message_id}`);
  const datos = caption ? leerTexto(caption) : null;
  const vence = new Date(Date.now() + DIAS_NOV * 864e5).toISOString();
  const fila: Row = { grupo, foto: ruta, vence, tg: `${chat}:${msg.message_id}`, quien, nombre: datos?.nombre ?? null, tallas: datos?.tallas ?? [] };
  const r = await sb("novedades?on_conflict=tg", "POST", fila, "return=representation,resolution=ignore-duplicates");
  // Las fotos de un álbum llegan casi al tiempo y solo una trae el texto. Cada una guarda su fila
  // PRIMERO y después busca a la otra, así nunca queda una foto sin nombre.
  if (!datos) {
    const her = (await sb(`novedades?select=nombre,tallas,vence&grupo=eq.${grupo}&nombre=not.is.null&limit=1`) || [])[0];
    if (her) await sb(`novedades?tg=eq.${encodeURIComponent(fila.tg)}&nombre=is.null`, "PATCH", { nombre: her.nombre, tallas: her.tallas, vence: her.vence });
    return; // solo responde la foto que trae el texto
  }
  await sb(`novedades?grupo=eq.${grupo}&nombre=is.null`, "PATCH", { nombre: datos.nombre, tallas: datos.tallas, vence });
  const id = r && r[0] ? r[0].id : "";
  if (!id) return; // mensaje repetido por Telegram
  limpiarNovedades().catch((e) => console.error("limpiar novedades", e));
  return decir(chat, `✅ <b>Publicada en la tienda</b> hasta el ${fechaCorta(vence)}\n👟 ${h(datos.nombre)}\n📏 ${textoTallas(datos.tallas)}` +
    (datos.tallas.length ? "" : "\n⚠️ No encontré tallas en el texto; en la tienda saldrá «consulta tallas».") +
    `\n\nQuitarla: /quitar_${id}\n10 días más: /renovar_${id}\nVer todas: /novedades`);
}

async function listarNovedades(chat: number) {
  const rs = await sb(`novedades?select=id,grupo,nombre,tallas,vence&activo=is.true&nombre=not.is.null&vence=gt.${new Date().toISOString()}&order=created_at.desc`) || [];
  const vistos = new Map<string, Row & { n: number }>();
  for (const r of rs) { const v = vistos.get(r.grupo); if (v) v.n++; else vistos.set(r.grupo, { ...r, n: 1 }); }
  if (!vistos.size) return decir(chat, "No hay novedades publicadas. Mándame una foto con el nombre y las tallas para publicarla.");
  const lineas = [...vistos.values()].map((r) =>
    `• <b>${h(r.nombre)}</b> · ${textoTallas(r.tallas)}${r.n > 1 ? ` · ${r.n} fotos` : ""}\n   hasta ${fechaCorta(r.vence)} · /quitar_${r.id} · /renovar_${r.id}`);
  return decir(chat, `🆕 <b>Novedades en la tienda (${vistos.size})</b>\n\n${lineas.join("\n")}`.slice(0, 4000));
}

async function cambiarNovedad(chat: number, accion: string, id: number) {
  const r = (await sb(`novedades?select=grupo,nombre&id=eq.${id}`) || [])[0];
  if (!r) return decir(chat, "No encontré esa novedad.");
  if (accion === "quitar") {
    await sb(`novedades?grupo=eq.${r.grupo}`, "PATCH", { activo: false });
    return decir(chat, `🗑 Quitada de la tienda: <b>${h(r.nombre)}</b>`);
  }
  const vence = new Date(Date.now() + DIAS_NOV * 864e5).toISOString();
  await sb(`novedades?grupo=eq.${r.grupo}`, "PATCH", { activo: true, vence });
  return decir(chat, `🔁 <b>${h(r.nombre)}</b> sigue en la tienda hasta el ${fechaCorta(vence)}`);
}

async function procesarUpdate(u: Row) {
  const msg = u.message;
  if (!msg || !msg.chat) return;
  const chat = msg.chat.id;
  const texto = String(msg.text || "").trim();
  const esImagen = msg.photo || String(msg.document?.mime_type || "").startsWith("image/");
  if (esImagen && chatPermitido(chat)) {
    const quien = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ");
    try { return await recibirFoto(msg, quien); }
    catch (e) { console.error(e); return decir(chat, "⚠️ No pude publicar la foto: " + h((e as Error).message).slice(0, 200)); }
  }
  if (texto.startsWith("/start") || texto.startsWith("/id")) {
    return decir(chat, chatPermitido(chat)
      ? "Listo, este chat recibe todos los movimientos de South Tennis.\nEscribe /caja para ver el saldo y el resumen de hoy."
      : "Tu chat id es: <code>" + chat + "</code>\nPonlo en los secretos de Supabase (TG_CHAT).");
  }
  if (!chatPermitido(chat)) return;
  if (/^\/(caja|saldo|hoy)\b/i.test(texto)) {
    try { return await resumenCaja(chat); }
    catch (e) { console.error(e); return decir(chat, "⚠️ No pude leer la caja: " + h((e as Error).message).slice(0, 200)); }
  }
  if (/^\/novedades\b/i.test(texto)) {
    try { return await listarNovedades(chat); }
    catch (e) { console.error(e); return decir(chat, "⚠️ No pude leer las novedades: " + h((e as Error).message).slice(0, 200)); }
  }
  const nv = texto.match(/^\/(quitar|renovar)_(\d+)/i);
  if (nv) {
    try { return await cambiarNovedad(chat, nv[1].toLowerCase(), +nv[2]); }
    catch (e) { console.error(e); return decir(chat, "⚠️ " + h((e as Error).message).slice(0, 200)); }
  }
  return decir(chat, "Comandos:\n/caja — saldo y resumen de hoy\n/novedades — fotos bajo pedido publicadas en la tienda\n\n📸 Mándame una foto con el nombre y las tallas (ej: <code>Jordan 4 negro · 38-42</code>) y la publico 10 días en la tienda.");
}

// ===== Entrada =====
Deno.serve(async (req) => {
  const url = new URL(req.url);
  try {
    // Configuración: abrir FN_URL?setup=<TG_SECRET> una vez en el navegador
    if (req.method === "GET" && url.searchParams.has("setup")) {
      if (!SECRET || !(await iguales(url.searchParams.get("setup") || "", SECRET))) return new Response("Clave incorrecta", { status: 403 });
      const j = await tg("setWebhook", { url: FN_URL, secret_token: SECRET, allowed_updates: ["message"] });
      await tg("setMyCommands", { commands: [
        { command: "caja", description: "Saldo de caja y resumen de hoy" },
        { command: "novedades", description: "Fotos bajo pedido publicadas en la tienda" },
      ] });
      return new Response(j.ok ? "Listo: el bot quedó conectado. Ahora escríbele /start en Telegram." : "Error: " + JSON.stringify(j), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (req.method !== "POST") return new Response("ok");

    // Mensajes de Telegram (traen la clave en el encabezado)
    const clave = req.headers.get("x-telegram-bot-api-secret-token");
    if (clave !== null) {
      if (!SECRET || !(await iguales(clave, SECRET))) return new Response("no", { status: 403 });
      await procesarUpdate(await req.json());
      return new Response("ok");
    }

    // Aviso de un cambio en el sistema (lo manda telegram.sql). Solo trae el número del evento:
    // los datos se leen de bot_eventos, así nadie puede inventar avisos llamando la función.
    const body = await req.json().catch(() => ({}));
    const id = Number(body && body.evento);
    if (Number.isInteger(id) && id > 0) await procesarEvento(id);
    return new Response("ok");
  } catch (e) {
    console.error(e);
    // A Telegram siempre se le responde 200 para que no repita el mismo mensaje sin parar
    return new Response("ok");
  }
});
