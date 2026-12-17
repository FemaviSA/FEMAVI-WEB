import { createClient } from "npm:@supabase/supabase-js@2";

// Recordatorio de pedidos aprobados sin imprimir (17/12/2026).
//
// Entre tantos mails se perdían pedidos para imprimir. El control está en el
// panel (solapa "Para imprimir"); esto es la red de abajo: de lunes a viernes
// a las 17 (cron "recordatorio-imprimir") manda UN mail a ventas@ y a
// santiago@ con los aprobados que nadie marcó como impresos. Si no hay
// ninguno, no manda nada: así es un mail que llama la atención y no uno más.
//
// Cualquiera puede llamar a esta función (va con la clave pública), así que
// no acepta destinatarios y sale como mucho una vez cada 3 horas. Con
// { prueba: true } va solo a santiago@.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const esc = (v: unknown) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const hora = (iso: string | null) => iso
  ? new Date(iso).toLocaleString("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  })
  : "sin mail";

const pesos = (n: unknown) =>
  "$ " + (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: 0 });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    let prueba = false;
    try { prueba = (await req.json())?.prueba === true; } catch { /* sin cuerpo */ }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Se "reclama" el envío marcando la hora, solo si el anterior fue hace
    // más de 3 horas (la prueba, 2 minutos). Si dos llamadas llegan juntas,
    // sale una sola.
    const clave = prueba ? "recordatorio-imprimir-prueba" : "recordatorio-imprimir";
    const espera = prueba ? 2 * 60 * 1000 : 3 * 60 * 60 * 1000;
    await supabase.from("avisos_programados").upsert(
      { clave, ultimo_at: "2000-01-01T00:00:00Z" }, { onConflict: "clave", ignoreDuplicates: true },
    );
    const ahora = new Date().toISOString();
    const { data: reclamo, error: errReclamo } = await supabase
      .from("avisos_programados")
      .update({ ultimo_at: ahora })
      .eq("clave", clave)
      .lt("ultimo_at", new Date(Date.now() - espera).toISOString())
      .select("clave");
    if (errReclamo) throw new Error(errReclamo.message);
    if (!reclamo?.length) return json({ ok: true, enviado: false, motivo: "muy_seguido" });

    const { data: pedidos, error } = await supabase
      .from("orders")
      .select("order_number, proyecto, company, client_code, seller_code, total, aprobado_notificado_at, status_changed_at")
      .eq("status", "aprobado")
      .is("impreso_at", null)
      .order("aprobado_notificado_at", { ascending: true, nullsFirst: true });
    if (error) throw new Error(error.message);

    if (!pedidos?.length) {
      // Nada que avisar: se libera la marca para no trabar el próximo.
      await supabase.from("avisos_programados").update({ ultimo_at: "2000-01-01T00:00:00Z" })
        .eq("clave", clave).eq("ultimo_at", ahora);
      return json({ ok: true, enviado: false, pendientes: 0 });
    }

    const { data: vend } = await supabase.from("sellers").select("code, name");
    const nombre = new Map((vend ?? []).map((v: { code: string; name: string }) => [v.code, v.name]));

    // FEMAVI y FemWay nunca juntos: una tabla para cada uno.
    const tabla = (titulo: string, color: string, lista: typeof pedidos) => !lista.length ? "" :
      `<h3 style="margin:18px 0 6px;font-size:15px;color:${color}">${titulo} · ${lista.length}</h3>` +
      '<table style="width:100%;border-collapse:collapse;font-size:13px">' +
      '<tr style="background:#f1f5f9;text-align:left">' +
      '<th style="padding:6px 8px">N°</th><th style="padding:6px 8px">Cliente</th>' +
      '<th style="padding:6px 8px">Vendedor</th><th style="padding:6px 8px">Aprobado</th>' +
      '<th style="padding:6px 8px;text-align:right">Total</th></tr>' +
      lista.map(p =>
        '<tr style="border-top:1px solid #e2e8f0">' +
        `<td style="padding:6px 8px;font-weight:bold">${esc(p.order_number)}</td>` +
        `<td style="padding:6px 8px">${esc(p.company)}${p.client_code ? ` <span style="color:#94a3b8">#${esc(p.client_code)}</span>` : ""}</td>` +
        `<td style="padding:6px 8px">${esc(p.seller_code ? (nombre.get(p.seller_code) ?? "Agente " + p.seller_code) : "Web")}</td>` +
        `<td style="padding:6px 8px;white-space:nowrap">${esc(hora(p.aprobado_notificado_at ?? p.status_changed_at))}</td>` +
        `<td style="padding:6px 8px;text-align:right;white-space:nowrap">${esc(pesos(p.total))}</td>` +
        "</tr>").join("") +
      "</table>";

    const femavi = pedidos.filter(p => p.proyecto !== "femway");
    const femway = pedidos.filter(p => p.proyecto === "femway");
    const n = pedidos.length;

    const html =
      '<div style="font-family:Arial,sans-serif;max-width:680px;margin:0 auto;color:#1a2b3c">' +
      '<div style="background:#b91c1c;padding:16px 24px;border-radius:8px 8px 0 0">' +
      `<h2 style="color:#fff;margin:0;font-size:19px">${n} pedido${n === 1 ? "" : "s"} aprobado${n === 1 ? "" : "s"} sin imprimir</h2>` +
      "</div>" +
      '<div style="border:1px solid #e2e8ee;border-top:none;padding:16px 24px;border-radius:0 0 8px 8px">' +
      '<p style="margin:0 0 4px;font-size:14px">Nadie los marcó como impresos en el panel. Puede que ya estén impresos y falte marcarlos: ' +
      'en ese caso, entrá a <a href="https://www.femavi.com.ar/admin/pedidos">Pedidos → Para imprimir</a> y tocá <strong>"Ya lo imprimí"</strong>.</p>' +
      tabla("FEMAVI", "#0369a1", femavi) +
      tabla("FemWay", "#6d28d9", femway) +
      '<p style="margin:16px 0 0;font-size:12px;color:#64748b">La planilla de cada uno está en el mail de APROBADO de ese pedido.</p>' +
      "</div></div>";

    const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
    if (!RESEND_KEY) throw new Error("RESEND_API_KEY no configurada");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + RESEND_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "FEMAVI Pedidos <pedidos@femavi.com.ar>",
        to: prueba ? ["santiago@femavi.com.ar"] : ["ventas@femavi.com.ar", "santiago@femavi.com.ar"],
        subject: (prueba ? "[PRUEBA] " : "") +
          `SIN IMPRIMIR · ${n} pedido${n === 1 ? "" : "s"} aprobado${n === 1 ? "" : "s"}`,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      console.error("Resend error:", res.status, err);
      await supabase.from("avisos_programados").update({ ultimo_at: "2000-01-01T00:00:00Z" })
        .eq("clave", clave).eq("ultimo_at", ahora);
      return json({ error: err }, 500);
    }
    return json({ ok: true, enviado: true, pendientes: n });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
