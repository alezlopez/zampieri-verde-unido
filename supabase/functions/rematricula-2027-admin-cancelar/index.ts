// Admin: cancela uma rematrícula 2027.
// - Estorna/cancela pagamentos no Asaas (quando houver)
// - Cancela o contrato na ZapSign (quando houver)
// - Reseta o aluno para que a família possa refazer o processo
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getPayment, listInstallmentPayments, refundPayment, refundInstallment, deletePayment } from "../_shared/asaas.ts";
import { enviarCancelamento } from "../_shared/rematricula-followup.ts";
import { loadPaymentsByCheckout } from "../_shared/checkout-rateio.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PAID = new Set(["CONFIRMED", "RECEIVED", "RECEIVED_IN_CASH"]);
const PENDING = new Set(["PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS"]);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const supaUrl = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");

    const userClient = createClient(supaUrl, anon, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: userData } = await userClient.auth.getUser();
    if (!userData?.user) return json({ error: "unauthorized" }, 401);

    const admin = createClient(supaUrl, service);
    const { data: permitido } = await admin.rpc("has_setor", {
      _user_id: userData.user.id,
      _setor: "rematricula",
    });
    if (!permitido) return json({ error: "forbidden" }, 403);

    const body = await req.json().catch(() => ({}));
    const idAluno = Number(body.id_aluno);
    const motivo = String(body.motivo || "").trim();
    if (!Number.isFinite(idAluno) || idAluno <= 0) return json({ error: "invalid_input" }, 400);
    if (motivo.length < 3) return json({ error: "motivo_obrigatorio" }, 400);
    // Estorno parcial (opcional): valor em reais; sem ele, estorna tudo o que foi pago
    const valorParcialBruto = body.valor_estorno;
    const valorParcial = valorParcialBruto == null || valorParcialBruto === "" ? null : Math.round(Number(valorParcialBruto) * 100) / 100;
    if (valorParcial !== null && !(valorParcial > 0)) return json({ error: "valor_estorno_invalido" }, 400);

    const { data: aluno, error: getErr } = await admin
      .from("alunos_rematricula_2027")
      .select(
        "id_aluno, nome_aluno, asaas_payment_id, asaas_checkout_id, valor_pago, isentar_valor_rematricula, zapsign_token, rematricula_concluida, contrato_gerado, contrato_assinado, responsavel_financeiro, nome_pai, celular_pai, telefone_pai, nome_mae, celular_mae, telefone_mae",
      )
      .eq("id_aluno", idAluno)
      .maybeSingle();
    if (getErr || !aluno) return json({ error: "not_found" }, 404);

    const avisos: string[] = [];
    const refunds: unknown[] = [];
    let estornado = 0;

    // 1) Asaas
    // Muitas rematrículas pagas pelo checkout guardaram só asaas_checkout_id (sem asaas_payment_id): antes o
    // cancelamento não achava o pagamento e cancelava SEM estornar. Agora busca os pagamentos pelo checkout.
    const valorPagoAntes = Number(aluno.valor_pago || 0);
    if (!aluno.asaas_payment_id && !aluno.asaas_checkout_id && valorPagoAntes > 0 && !aluno.isentar_valor_rematricula) {
      return json({ error: "pagamento_nao_encontrado" }, 409);
    }
    if (aluno.asaas_payment_id || aluno.asaas_checkout_id) {
      let payments: any[] = [];
      let installmentId: string | null = null;
      try {
        if (!aluno.asaas_payment_id) {
          const tot = await loadPaymentsByCheckout(admin, aluno.asaas_checkout_id, { allowApiFallback: true });
          payments = tot?.payments ?? [];
          const insts = new Set(payments.map((p) => p.installment).filter(Boolean));
          if (insts.size === 1) installmentId = Array.from(insts)[0] as string;
        } else {
        const inst = await listInstallmentPayments(aluno.asaas_payment_id).catch(() => null);
        if (inst?.data && Array.isArray(inst.data) && inst.data.length > 0) {
          payments = inst.data;
          installmentId = aluno.asaas_payment_id;
        } else {
          const p = await getPayment(aluno.asaas_payment_id);
          if (p?.installment) {
            const d = await listInstallmentPayments(p.installment);
            payments = d?.data || [p];
            installmentId = p.installment;
          } else if (p) {
            payments = [p];
          }
        }
        }
      } catch (e) {
        // Sem saber o que foi pago não dá para estornar: não cancela, para poder tentar de novo
        return json({ error: "consulta_asaas_falhou", detail: (e as Error).message }, 502);
      }

      const parcelasPagas = payments.filter((p) => PAID.has(p.status));
      const totalPago = Math.round(parcelasPagas.reduce((t, p) => t + Number(p.value || 0), 0) * 100) / 100;
      if (valorParcial !== null && valorParcial > totalPago + 0.001) {
        return json({ error: "valor_estorno_maior_que_pago", total_pago: totalPago }, 400);
      }
      // Rematrícula paga, mas nenhum pagamento confirmado encontrado no Asaas: não cancela às cegas
      if (parcelasPagas.length === 0 && valorPagoAntes > 0 && !aluno.isentar_valor_rematricula) {
        return json({ error: "pagamento_nao_encontrado" }, 409);
      }
      const parcial = valorParcial !== null && valorParcial < totalPago - 0.001;
      const descricao = motivo.slice(0, 250);

      // Estorno: se falhar no Asaas, NÃO cancela (antes cancelava e apagava o vínculo com o pagamento,
      // impedindo nova tentativa pelo painel)
      try {
        if (parcelasPagas.length > 0 && installmentId) {
          // Parcelado no cartão: o Asaas estorna o parcelamento (inteiro ou parte), não parcela a parcela
          const r = await refundInstallment(installmentId, { description: descricao, ...(parcial ? { value: valorParcial! } : {}) });
          estornado = parcial ? valorParcial! : totalPago;
          refunds.push({ id: installmentId, action: parcial ? "refund_installment_partial" : "refund_installment", status: r?.status });
        } else if (parcelasPagas.length > 0) {
          // À vista (Pix ou cartão): estorna cada pagamento; no parcial, até completar o valor pedido
          let falta = parcial ? valorParcial! : totalPago;
          for (const p of parcelasPagas) {
            if (falta <= 0.001) break;
            const valorP = Number(p.value || 0);
            const vai = Math.min(valorP, Math.round(falta * 100) / 100);
            const r = await refundPayment(p.id, { description: descricao, ...(vai < valorP - 0.001 ? { value: vai } : {}) });
            estornado += vai;
            falta -= vai;
            refunds.push({ id: p.id, action: vai < valorP - 0.001 ? "refund_partial" : "refund", status: r?.status });
          }
        }
      } catch (e) {
        return json({
          error: "estorno_falhou",
          detail: (e as Error).message,
          partial: refunds,
        }, 502);
      }
      estornado = Math.round(estornado * 100) / 100;

      // Cobranças futuras ainda não pagas: cancela
      for (const p of payments.filter((x) => PENDING.has(x.status))) {
        try {
          await deletePayment(p.id);
          refunds.push({ id: p.id, action: "delete" });
        } catch (e) {
          avisos.push(`Falha ao cancelar a cobrança pendente ${p.id}: ${(e as Error).message}`);
        }
      }
    }

    // 2) ZapSign
    let contratoCancelado = false;
    if (aluno.zapsign_token) {
      const zToken = Deno.env.get("ZAPSIGN_API_TOKEN");
      if (!zToken) {
        avisos.push("ZAPSIGN_API_TOKEN não configurado — contrato não foi cancelado.");
      } else {
        try {
          const resp = await fetch(`https://api.zapsign.com.br/api/v1/docs/${aluno.zapsign_token}/`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${zToken}` },
          });
          if (resp.ok) contratoCancelado = true;
          else {
            const raw = await resp.text().catch(() => "");
            avisos.push(`ZapSign respondeu ${resp.status} ao cancelar o contrato. ${raw.slice(0, 200)}`);
          }
        } catch (e) {
          avisos.push(`Falha ao cancelar o contrato na ZapSign: ${(e as Error).message}`);
        }
      }
    }

    // 3) Reset do aluno
    const agora = new Date().toISOString();
    const { error: upErr } = await admin
      .from("alunos_rematricula_2027")
      .update({
        contrato_gerado: false,
        contrato_assinado: false,
        link_contrato: null,
        zapsign_token: null,
        rematricula_concluida: false,
        conferida: false,
        conferida_em: null,
        conferida_por: null,
        asaas_checkout_id: null,
        asaas_payment_id: null,
        checkout_url: null,
        checkout_criado_em: null,
        forma_pagamento: null,
        parcelas: null,
        valor_pago: null,
        data_pagamento: null,
        email_conclusao_enviado_em: null,
        cancelada: true,
        cancelada_em: agora,
        cancelada_por: userData.user.id,
        motivo_cancelamento: motivo,
        estorno_valor: estornado > 0 ? estornado : null,
        estorno_em: estornado > 0 ? agora : null,
        prazo_cancelamento_em: null,
      })
      .eq("id_aluno", idAluno);
    if (upErr) throw upErr;

    await admin.from("rematricula_2027_alteracoes").insert({
      id_aluno: idAluno,
      campo: "cancelamento",
      valor_anterior: aluno.rematricula_concluida ? "concluida" : "em_andamento",
      valor_novo: `cancelada: ${motivo}${estornado > 0 ? ` (estorno R$ ${estornado.toFixed(2)})` : ""}`,
    }).then(() => null, () => null);

    await admin.rpc("notificar_admin", {
      _setor: "rematricula",
      _tipo: "rematricula_cancelada",
      _titulo: "Rematrícula cancelada",
      _descricao: `${aluno.nome_aluno} — ${motivo}`,
      _link: "/rematricula2027/admin",
      _ref_id: String(idAluno),
    }).then(() => null, () => null);

    // 4) Aviso de cancelamento no WhatsApp (mesmo template do cancelamento automático)
    let avisoEnviado = false;
    try {
      const env = await enviarCancelamento(aluno as any, motivo);
      avisoEnviado = env.sucesso;
      await admin.from("rematricula_2027_followup_envios").upsert(
        {
          id_aluno: idAluno,
          etapa: "cancelada",
          sequencia: 0,
          template: "rematricula2027_cancelada",
          destino: env.destino,
          sucesso: env.sucesso,
          payload: env.payload as any,
          enviado_em: agora,
        },
        { onConflict: "id_aluno,etapa,sequencia" },
      );
      if (!env.sucesso) avisos.push("Não foi possível enviar o aviso de cancelamento no WhatsApp.");
    } catch (e) {
      avisos.push(`Falha ao enviar o aviso de cancelamento: ${(e as Error).message}`);
    }

    return json({
      ok: true,
      aviso_enviado: avisoEnviado,
      estornado,
      contrato_cancelado: contratoCancelado,
      refunds,
      avisos,
    });
  } catch (e) {
    console.error("[rematricula-2027-admin-cancelar]", e);
    return json({ error: (e as Error).message }, 500);
  }
});
