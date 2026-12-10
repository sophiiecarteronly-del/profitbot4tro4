import { createFileRoute } from "@tanstack/react-router";
import { ClientOnly } from "@tanstack/react-router";
import { ProfitBot } from "@/components/ProfitBot";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: "PROFITBOT 4.0 — Panel flotante" }, { name: "description", content: "Bot de señales para Binomo con filtro del 90%." }] }),
  component: () => <div className="pb-stage"><ClientOnly><ProfitBot /></ClientOnly></div>,
});
