import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlarmClock,
  ArrowLeft,
  Download,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/hooks/use-toast";
import { erroDaFunction, mensagemAmigavel } from "@/lib/mensagensErro";

interface EnvioFollowup {
  etapa: string;
  sequencia: number;
  template: string;
  destino: string | null;
  sucesso: boolean;
  enviado_em: string;
}

interface LinhaFollowup {
  id_aluno: number;
  nome_aluno: string;
  curso_atual: string | null;
  curso_2027: string | null;
  turno_escolhido: string | null;
  responsavel_financeiro: string | null;
  contrato_gerado: boolean;
  contrato_assinado: boolean;
  rematricula_concluida: boolean;
  link_contrato: string | null;
  checkout_url: string | null;
  checkout_criado_em: string | null;
  updated_at: string | null;
  qtd_alteracoes: number;
  nome_pai: string | null;
  celular_pai: string | null;
  email_pai: string | null;
  nome_mae: string | null;
  celular_mae: string | null;
  email_mae: string | null;
  cancelada?: boolean | null;
  followup_pausado?: boolean | null;
  prazo_cancelamento_em?: string | null;
  followup_envios?: EnvioFollowup[] | null;
}

type Etapa = "nao_iniciou" | "preenchendo" | "nao_assinou" | "nao_pagou";

const ETAPA_TEMPLATE: Record<Etapa, "parou" | "assinar" | "pagar" | null> = {
  nao_iniciou: null,
  preenchendo: "parou",
  nao_assinou: "assinar",
  nao_pagou: "pagar",
};


const ETAPAS: { id: Etapa; titulo: string; descricao: string; cor: string }[] = [
  {
    id: "nao_iniciou",
    titulo: "Não iniciou",
    descricao: "Nenhum acesso ou dado atualizado até agora",
    cor: "bg-muted text-muted-foreground",
  },
  {
    id: "preenchendo",
    titulo: "Começou e parou",
    descricao: "Atualizou dados, mas não chegou a gerar o contrato",
    cor: "bg-amber-100 text-amber-900",
  },
  {
    id: "nao_assinou",
    titulo: "Contrato não assinado",
    descricao: "Contrato gerado, aguardando assinatura",
    cor: "bg-orange-100 text-orange-900",
  },
  {
    id: "nao_pagou",
    titulo: "Assinou e não pagou",
    descricao: "Contrato assinado, pagamento pendente",
    cor: "bg-red-100 text-red-900",
  },
];

const etapaDe = (l: LinhaFollowup): Etapa | null => {
  if (l.rematricula_concluida || l.cancelada) return null;
  if (l.contrato_assinado) return "nao_pagou";
  if (l.contrato_gerado) return "nao_assinou";
  if (l.qtd_alteracoes > 0 || l.turno_escolhido) return "preenchendo";
  return "nao_iniciou";
};

const dataHora = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const horasAte = (iso: string) => (new Date(iso).getTime() - Date.now()) / 3600000;


const diasDesde = (iso: string | null) => {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  return Math.max(0, Math.floor(ms / 86400000));
};

const wa = (tel: string | null) => {
  const d = (tel || "").replace(/\D/g, "");
  if (d.length < 10) return null;
  return `https://wa.me/${d.startsWith("55") ? d : `55${d}`}`;
};

const Contato = ({
  nome,
  celular,
  email,
  papel,
}: {
  nome: string | null;
  celular: string | null;
  email: string | null;
  papel: string;
}) => {
  if (!nome && !celular && !email) return null;
  const link = wa(celular);
  return (
    <div className="text-xs">
      <span className="text-muted-foreground">{papel}: </span>
      <span className="font-medium">{nome || "—"}</span>
      <span className="ml-2 inline-flex items-center gap-2">
        {link && (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-zampieri-green-dark underline"
          >
            <MessageCircle className="w-3 h-3" />
            {celular}
          </a>
        )}
        {email && (
          <a
            href={`mailto:${email}`}
            className="inline-flex items-center gap-1 text-muted-foreground underline"
          >
            <Mail className="w-3 h-3" />
            {email}
          </a>
        )}
      </span>
    </div>
  );
};

interface EnvioIntencao {
  tipo: string;
  sequencia: number;
  template: string;
  destino: string | null;
  sucesso: boolean;
  enviado_em: string;
}

interface LinhaIntencao {
  id_aluno: number;
  nome_aluno: string;
  curso_atual: string | null;
  curso_2027: string | null;
  nome_pai: string | null;
  celular_pai: string | null;
  email_pai: string | null;
  nome_mae: string | null;
  celular_mae: string | null;
  email_mae: string | null;
  contrato_gerado: boolean;
  contrato_assinado: boolean;
  rematricula_concluida: boolean;
  cancelada: boolean;
  status: string;
  motivo: string | null;
  motivo_texto: string | null;
  respondido_em: string | null;
  pausado: boolean;
  envios: EnvioIntencao[] | null;
}

const STATUS_INTENCAO: { id: string; titulo: string; cor: string }[] = [
  { id: "sem_resposta", titulo: "Sem resposta", cor: "bg-muted text-muted-foreground" },
  { id: "vai_rematricular", titulo: "Vai rematricular", cor: "bg-emerald-100 text-emerald-900" },
  { id: "indeciso", titulo: "Ainda não decidiu", cor: "bg-amber-100 text-amber-900" },
  { id: "nao_vai", titulo: "Não vai rematricular", cor: "bg-red-100 text-red-900" },
];

const MOTIVOS_LABEL: Record<string, string> = {
  financeiro: "Financeiro",
  mudanca: "Mudança de cidade/escola",
  insatisfacao: "Insatisfação",
  outro: "Outro",
};

const Rematricula2027Followup = () => {
  const { loading: authLoading , podeAcessar } = useAuth();
  const [linhas, setLinhas] = useState<LinhaFollowup[]>([]);
  const [loading, setLoading] = useState(true);
  const [busca, setBusca] = useState("");
  const [etapa, setEtapa] = useState<Etapa>("nao_pagou");
  const [soPausados, setSoPausados] = useState(false);
  const [enviando, setEnviando] = useState<string | null>(null);
  const [aba, setAba] = useState<"etapas" | "intencao">("etapas");
  const [intencao, setIntencao] = useState<LinhaIntencao[]>([]);
  const [statusInt, setStatusInt] = useState<string>("sem_resposta");


  useEffect(() => {
    document.title = "Follow-up — Rematrícula 2027";
  }, []);

  const carregar = async () => {
    setLoading(true);
    const [{ data }, { data: dataInt }] = await Promise.all([
      supabase.rpc("rematricula_2027_admin_listagem"),
      supabase.rpc("rematricula_2027_admin_intencao_listagem" as never),
    ]);
    setLinhas((data as unknown as LinhaFollowup[]) ?? []);
    setIntencao((dataInt as unknown as LinhaIntencao[]) ?? []);
    setLoading(false);
  };

  useEffect(() => {
    if (podeAcessar("rematricula")) carregar();
  }, [podeAcessar("rematricula")]);

  /** Planilha com cada aluno: etapa do processo, resposta da intenção e follow-ups enviados. */
  const exportarCsv = () => {
    const porAluno = new Map<number, { f?: LinhaFollowup; i?: LinhaIntencao }>();
    for (const f of linhas) porAluno.set(f.id_aluno, { ...porAluno.get(f.id_aluno), f });
    for (const i of intencao) porAluno.set(i.id_aluno, { ...porAluno.get(i.id_aluno), i });

    const etapaTexto = (f?: LinhaFollowup) => {
      if (!f) return "";
      if (f.cancelada) return "Cancelada";
      if (f.rematricula_concluida) return "Concluída";
      const e = etapaDe(f);
      return e ? ETAPAS.find((x) => x.id === e)?.titulo ?? e : "";
    };
    const data = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR") : "");
    const ultimo = <T extends { enviado_em: string }>(lista?: T[] | null) =>
      (lista ?? []).slice().sort((a, b) => b.enviado_em.localeCompare(a.enviado_em))[0];

    const cab = [
      "codigo_aluno", "aluno", "turma_2026", "turma_2027", "resp_financeiro",
      "mae", "celular_mae", "email_mae", "pai", "celular_pai", "email_pai",
      "etapa_rematricula", "intencao_resposta", "intencao_motivo", "intencao_motivo_texto", "intencao_respondido_em",
      "intencao_mensagens_enviadas", "intencao_ultima_mensagem",
      "followup_mensagens_enviadas", "followup_ultima_mensagem", "followup_ultimo_modelo",
      "followup_pausado", "prazo_cancelamento",
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const linhasCsv = Array.from(porAluno.values())
      .map(({ f, i }) => ({ f, i, base: f ?? i! }))
      .sort((a, b) => (a.base.curso_atual ?? "").localeCompare(b.base.curso_atual ?? "", "pt-BR") || a.base.nome_aluno.localeCompare(b.base.nome_aluno, "pt-BR"))
      .map(({ f, i, base }) => {
        const envF = (f?.followup_envios ?? []).filter((e) => e.sucesso);
        const envI = (i?.envios ?? []).filter((e) => e.sucesso);
        const uF = ultimo(envF);
        const uI = ultimo(envI);
        return [
          base.id_aluno, base.nome_aluno, base.curso_atual, base.curso_2027, f?.responsavel_financeiro,
          base.nome_mae, base.celular_mae, base.email_mae, base.nome_pai, base.celular_pai, base.email_pai,
          etapaTexto(f),
          i ? STATUS_INTENCAO.find((x) => x.id === i.status)?.titulo ?? i.status : "",
          i?.motivo ? MOTIVOS_LABEL[i.motivo] ?? i.motivo : "",
          i?.motivo_texto, data(i?.respondido_em),
          envI.length || "", data(uI?.enviado_em),
          envF.length || "", data(uF?.enviado_em), uF?.template,
          f?.followup_pausado ? "sim" : "", data(f?.prazo_cancelamento_em),
        ].map(esc).join(";");
      });
    const blob = new Blob(["\uFEFF" + [cab.join(";"), ...linhasCsv].join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `rematricula-2027-followup-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const alternarPausaIntencao = async (l: LinhaIntencao, pausado: boolean) => {
    setIntencao((prev) =>
      prev.map((x) => (x.id_aluno === l.id_aluno ? { ...x, pausado } : x)),
    );
    const { error } = await supabase.rpc("rematricula_2027_admin_intencao_pausar" as never, {
      _id_aluno: l.id_aluno,
      _pausado: pausado,
    } as never);
    if (error) {
      toast({ title: "Não foi possível alterar o envio", variant: "destructive" });
      carregar();
    }
  };

  const enviarIntencao = async (l: LinhaIntencao, tipo: string) => {
    setEnviando(`int-${l.id_aluno}-${tipo}`);
    const { data, error } = await supabase.functions.invoke("rematricula-2027-intencao", {
      body: { modo: "manual", id_aluno: l.id_aluno, tipo, sequencia: 1 },
    });
    setEnviando(null);
    if (error || (data as any)?.error) {
      toast({
        title: "Falha ao enviar a mensagem",
        description: mensagemAmigavel((await erroDaFunction(error, data)) || "falha_envio"),
        variant: "destructive",
      });
      return;
    }
    toast({ title: "Mensagem enviada", description: l.nome_aluno });
    carregar();
  };


  const alternarPausa = async (l: LinhaFollowup, pausado: boolean) => {
    setLinhas((prev) =>
      prev.map((x) => (x.id_aluno === l.id_aluno ? { ...x, followup_pausado: pausado } : x)),
    );
    const { error } = await supabase.rpc("rematricula_2027_admin_followup_pausar", {
      _id_aluno: l.id_aluno,
      _pausado: pausado,
    });
    if (error) {
      toast({ title: "Não foi possível alterar o follow-up", description: mensagemAmigavel(error), variant: "destructive" });
      carregar();
    }
  };

  const reenviar = async (l: LinhaFollowup, sequencia: number) => {
    const tpl = ETAPA_TEMPLATE[etapa];
    if (!tpl) return;
    setEnviando(`${l.id_aluno}-${sequencia}`);
    const { data, error } = await supabase.functions.invoke("rematricula-2027-followup", {
      body: { modo: "manual", id_aluno: l.id_aluno, etapa: tpl, sequencia },
    });
    setEnviando(null);
    if (error || (data as any)?.error) {
      toast({
        title: "Falha ao enviar a mensagem",
        description: mensagemAmigavel((await erroDaFunction(error, data)) || "falha_envio"),
        variant: "destructive",
      });
      return;
    }
    toast({ title: `Mensagem ${sequencia} enviada`, description: l.nome_aluno });
    carregar();
  };

  const porEtapa = useMemo(() => {
    const mapa: Record<Etapa, LinhaFollowup[]> = {
      nao_iniciou: [],
      preenchendo: [],
      nao_assinou: [],
      nao_pagou: [],
    };
    linhas.forEach((l) => {
      const e = etapaDe(l);
      if (e) mapa[e].push(l);
    });
    return mapa;
  }, [linhas]);

  const lista = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return porEtapa[etapa]
      .filter(
        (l) =>
          (!soPausados || l.followup_pausado) &&
          (!termo ||
            l.nome_aluno.toLowerCase().includes(termo) ||
            String(l.id_aluno).includes(termo)),
      )
      .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
  }, [porEtapa, etapa, busca, soPausados]);

  const porStatusIntencao = useMemo(() => {
    const mapa: Record<string, LinhaIntencao[]> = {
      sem_resposta: [],
      vai_rematricular: [],
      indeciso: [],
      nao_vai: [],
    };
    intencao
      .filter((l) => !l.rematricula_concluida && !l.cancelada)
      .forEach((l) => {
        (mapa[l.status] ?? mapa.sem_resposta).push(l);
      });
    return mapa;
  }, [intencao]);

  const listaIntencao = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return (porStatusIntencao[statusInt] ?? [])
      .filter(
        (l) =>
          !termo ||
          l.nome_aluno.toLowerCase().includes(termo) ||
          String(l.id_aluno).includes(termo),
      )
      .sort((a, b) => a.nome_aluno.localeCompare(b.nome_aluno));
  }, [porStatusIntencao, statusInt, busca]);



  if (authLoading || !podeAcessar("rematricula")) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-zampieri-green-dark" />
      </div>
    );
  }

  const etapaAtual = ETAPAS.find((e) => e.id === etapa)!;

  return (
    <main className="min-h-screen bg-muted/30 p-4 md:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link
              to="/rematricula2027/admin"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-zampieri-green-dark"
            >
              <ArrowLeft className="w-3 h-3" /> Voltar ao painel
            </Link>
            <h1 className="font-serif text-2xl font-bold text-zampieri-green-dark">
              Follow-up da Rematrícula 2027
            </h1>
            <p className="text-sm text-muted-foreground">
              Quem parou no meio do processo, por etapa, com os contatos para acompanhamento.
            </p>
          </div>
          <div className="flex gap-2">
          <Button variant="outline" onClick={exportarCsv} disabled={loading || (linhas.length === 0 && intencao.length === 0)}>
            <Download className="w-4 h-4 mr-2" />
            Exportar CSV
          </Button>
          <Button variant="outline" onClick={carregar} disabled={loading}>
            {loading ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4 mr-2" />
            )}
            Atualizar
          </Button>
          </div>
        </header>

        <div className="flex gap-2">
          {[
            { id: "etapas" as const, rotulo: "Etapas do processo" },
            { id: "intencao" as const, rotulo: "Intenção (quem não iniciou)" },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setAba(t.id)}
              className={`rounded-full border px-4 py-1.5 text-sm transition-colors ${
                aba === t.id
                  ? "border-zampieri-green-dark bg-zampieri-green-dark text-white"
                  : "border-border bg-white text-muted-foreground hover:border-zampieri-green-dark"
              }`}
            >
              {t.rotulo}
            </button>
          ))}
        </div>

        {aba === "etapas" && (
        <>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">

          {ETAPAS.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => setEtapa(e.id)}
              className={`rounded-lg border p-4 text-left transition-colors ${
                etapa === e.id
                  ? "border-zampieri-green-dark bg-white ring-1 ring-zampieri-green-dark"
                  : "border-border bg-white hover:border-zampieri-green-dark"
              }`}
            >
              <p className="text-xs text-muted-foreground">{e.titulo}</p>
              <p className="text-2xl font-bold text-zampieri-green-dark">
                {porEtapa[e.id].length}
              </p>
            </button>
          ))}
        </div>

        <div className="rounded-lg border border-border bg-white p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold text-zampieri-green-dark">{etapaAtual.titulo}</h2>
              <p className="text-xs text-muted-foreground">{etapaAtual.descricao}</p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch checked={soPausados} onCheckedChange={setSoPausados} />
                Só follow-up pausado
              </label>
              <div className="relative min-w-[240px]">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  placeholder="Buscar por nome ou ID"
                  className="pl-9"
                />
              </div>
            </div>
          </div>




          {loading && (
            <p className="py-8 text-center text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin inline" />
            </p>
          )}

          {!loading && lista.length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Nenhum aluno nesta etapa.
            </p>
          )}

          <div className="space-y-3">
            {lista.map((l) => {
              const dias = diasDesde(l.updated_at);
              const diasCheckout = diasDesde(l.checkout_criado_em);
              return (
                <div
                  key={l.id_aluno}
                  className="rounded-lg border border-border p-3 md:flex md:items-start md:justify-between md:gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-zampieri-green-dark">{l.nome_aluno}</p>
                      <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${etapaAtual.cor}`}>
                        {etapaAtual.titulo}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      ID {l.id_aluno} · {l.curso_atual || "—"} → {l.curso_2027 || "—"}
                      {l.turno_escolhido ? ` · ${l.turno_escolhido}` : ""}
                    </p>
                    <Contato
                      papel="Mãe"
                      nome={l.nome_mae}
                      celular={l.celular_mae}
                      email={l.email_mae}
                    />
                    <Contato
                      papel="Pai"
                      nome={l.nome_pai}
                      celular={l.celular_pai}
                      email={l.email_pai}
                    />
                  </div>

                  <div className="mt-3 md:mt-0 md:text-right space-y-1 shrink-0">
                    <p className="text-xs text-muted-foreground">
                      {dias === null
                        ? "Sem atividade registrada"
                        : dias === 0
                        ? "Atualizado hoje"
                        : `Última atividade há ${dias} dia${dias > 1 ? "s" : ""}`}
                    </p>
                    {etapa === "nao_pagou" && l.checkout_criado_em && (
                      <p className="text-xs text-muted-foreground">
                        Checkout criado há {diasCheckout} dia{diasCheckout === 1 ? "" : "s"}
                      </p>
                    )}
                    <div className="flex md:justify-end gap-3">
                      {l.link_contrato && (
                        <a
                          href={l.link_contrato}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-zampieri-green-dark underline"
                        >
                          <ExternalLink className="w-3 h-3" /> Contrato
                        </a>
                      )}
                      {etapa === "nao_pagou" && l.checkout_url && (
                        <a
                          href={l.checkout_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-zampieri-green-dark underline"
                        >
                          <ExternalLink className="w-3 h-3" /> Checkout
                        </a>
                      )}
                    </div>

                    {ETAPA_TEMPLATE[etapa] && (
                      <div className="pt-2 mt-2 border-t border-border space-y-2">
                        <div className="flex md:justify-end flex-wrap items-center gap-2">
                          {[1, 2, 3].map((s) => {
                            const env = (l.followup_envios ?? []).find(
                              (e) => e.etapa === ETAPA_TEMPLATE[etapa] && e.sequencia === s,
                            );
                            return (
                              <Button
                                key={s}
                                size="sm"
                                variant={env ? "secondary" : "outline"}
                                className="h-7 px-2 text-[11px]"
                                disabled={enviando === `${l.id_aluno}-${s}`}
                                onClick={() => reenviar(l, s)}
                                title={env ? `Enviada em ${dataHora(env.enviado_em)}` : "Enviar agora"}
                              >
                                {enviando === `${l.id_aluno}-${s}` ? (
                                  <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                                ) : (
                                  <Send className="w-3 h-3 mr-1" />
                                )}
                                Msg {s}
                                {env ? ` · ${dataHora(env.enviado_em)}` : ""}
                              </Button>
                            );
                          })}
                        </div>
                        {etapa === "nao_pagou" && l.prazo_cancelamento_em && (
                          <p
                            className={`text-xs inline-flex items-center gap-1 ${
                              horasAte(l.prazo_cancelamento_em) < 24
                                ? "font-semibold text-red-700"
                                : "text-muted-foreground"
                            }`}
                          >
                            <AlarmClock className="w-3 h-3" />
                            Cancelamento automático em {dataHora(l.prazo_cancelamento_em)}
                          </p>
                        )}
                        <label className="flex md:justify-end items-center gap-2 text-xs text-muted-foreground">
                          <Switch
                            checked={!!l.followup_pausado}
                            onCheckedChange={(v) => alternarPausa(l, v)}
                          />
                          Pausar follow-up
                        </label>
                      </div>
                    )}
                  </div>

                </div>
              );
            })}
          </div>
        </div>
        </>
        )}

        {aba === "intencao" && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {STATUS_INTENCAO.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStatusInt(s.id)}
                  className={`rounded-lg border p-4 text-left transition-colors ${
                    statusInt === s.id
                      ? "border-zampieri-green-dark bg-white ring-1 ring-zampieri-green-dark"
                      : "border-border bg-white hover:border-zampieri-green-dark"
                  }`}
                >
                  <p className="text-xs text-muted-foreground">{s.titulo}</p>
                  <p className="text-2xl font-bold text-zampieri-green-dark">
                    {porStatusIntencao[s.id]?.length ?? 0}
                  </p>
                </button>
              ))}
            </div>

            <div className="rounded-lg border border-border bg-white p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-zampieri-green-dark">
                    {STATUS_INTENCAO.find((s) => s.id === statusInt)?.titulo}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Pergunta de intenção enviada por WhatsApp, com botões de resposta.
                  </p>
                </div>
                <div className="relative min-w-[240px]">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={busca}
                    onChange={(e) => setBusca(e.target.value)}
                    placeholder="Buscar por nome ou ID"
                    className="pl-9"
                  />
                </div>
              </div>

              {!loading && listaIntencao.length === 0 && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Nenhum aluno nesta situação.
                </p>
              )}

              <div className="space-y-3">
                {listaIntencao.map((l) => {
                  const cor = STATUS_INTENCAO.find((s) => s.id === l.status)?.cor ?? "";
                  const envios = l.envios ?? [];
                  return (
                    <div
                      key={l.id_aluno}
                      className="rounded-lg border border-border p-3 md:flex md:items-start md:justify-between md:gap-4"
                    >
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-zampieri-green-dark">{l.nome_aluno}</p>
                          <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${cor}`}>
                            {STATUS_INTENCAO.find((s) => s.id === l.status)?.titulo}
                          </span>
                          {l.motivo && (
                            <span className="rounded px-2 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
                              {MOTIVOS_LABEL[l.motivo] ?? l.motivo}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          ID {l.id_aluno} · {l.curso_atual || "—"} → {l.curso_2027 || "—"}
                          {l.respondido_em ? ` · respondeu em ${dataHora(l.respondido_em)}` : ""}
                        </p>
                        {l.motivo_texto && (
                          <p className="text-xs text-muted-foreground italic">"{l.motivo_texto}"</p>
                        )}
                        <Contato
                          papel="Mãe"
                          nome={l.nome_mae}
                          celular={l.celular_mae}
                          email={l.email_mae}
                        />
                        <Contato
                          papel="Pai"
                          nome={l.nome_pai}
                          celular={l.celular_pai}
                          email={l.email_pai}
                        />
                      </div>

                      <div className="mt-3 md:mt-0 md:text-right space-y-2 shrink-0">
                        {envios.length > 0 && (
                          <p className="text-xs text-muted-foreground">
                            Última mensagem: {dataHora(envios[envios.length - 1].enviado_em)}
                          </p>
                        )}
                        <div className="flex md:justify-end flex-wrap gap-2">
                          {[
                            { tipo: "pergunta", rotulo: "Perguntar" },
                            { tipo: "lembrete", rotulo: "Lembrete" },
                            { tipo: "motivo", rotulo: "Pedir motivo" },
                          ].map((b) => (
                            <Button
                              key={b.tipo}
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px]"
                              disabled={enviando === `int-${l.id_aluno}-${b.tipo}`}
                              onClick={() => enviarIntencao(l, b.tipo)}
                            >
                              {enviando === `int-${l.id_aluno}-${b.tipo}` ? (
                                <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                              ) : (
                                <Send className="w-3 h-3 mr-1" />
                              )}
                              {b.rotulo}
                            </Button>
                          ))}
                        </div>
                        <label className="flex md:justify-end items-center gap-2 text-xs text-muted-foreground">
                          <Switch
                            checked={!!l.pausado}
                            onCheckedChange={(v) => alternarPausaIntencao(l, v)}
                          />
                          Pausar envios
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

      </div>
    </main>
  );
};

export default Rematricula2027Followup;
