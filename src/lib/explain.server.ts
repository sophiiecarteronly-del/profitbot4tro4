import { streamResponse, GatewayError } from "@lovable.dev/ai-gateway";

export type ExplainInput = {
  dir: string; conf: number; exp: string; res?: "win" | "loss" | undefined;
  checks: string[]; candles: { o: number; h: number; l: number; c: number }[]; image?: string | undefined;
};

export async function explainSignalServer(d: ExplainInput): Promise<{ text: string; error?: string }> {
  const resTxt = d.res === "loss" ? "La entrada SALIÓ PERDIDA. Explicá con honestidad por qué falló: qué señal engañó, qué se pasó por alto (falsa ruptura, barrido de liquidez, soporte/resistencia cercana, agotamiento, mercado lateral) y qué habría que mirar la próxima vez."
    : d.res === "win" ? "La entrada SALIÓ GANADORA. Explicá qué la confirmó." : "Todavía no se sabe el resultado.";
  const prompt = `Sos un trader experto en scalping de opciones binarias de muy corto plazo (1-5 min) sobre Crypto IDX en Binomo y Stockity: leés momentum, microestructura, barridos de liquidez, rechazos en soportes/resistencias y velas de agotamiento. Aun siendo scalper, solo das entrada con confianza >= 90%. Señal: ${d.dir} con ${d.conf}% de confluencia, vencimiento ${d.exp}.
${resTxt}
Filtros del motor: ${d.checks.join(" | ")}.
Velas leídas de la pantalla real de Binomo (escala en píxeles, más alto = precio mayor), últimas ${d.candles.length}, de la más vieja a la más nueva: ${d.candles.map((c) => `${Math.round(c.o)}/${Math.round(c.h)}/${Math.round(c.l)}/${Math.round(c.c)}`).join(" ")}.
${d.image ? "Tenés también la captura del gráfico de Binomo en el momento de la señal: describí lo que se ve en ella." : ""}
Respondé en español rioplatense, en 5 a 8 puntos breves con viñetas "•", sin inventar precios que no se ven. Terminá con una línea "Lección:" de una frase.`;
  const content: ({ type: "input_text"; text: string } | { type: "input_image"; image_url: string; detail: "auto" })[] = [{ type: "input_text", text: prompt }];
  if (d.image) content.push({ type: "input_image", image_url: `data:image/jpeg;base64,${d.image}`, detail: "auto" });
  try {
    const stream = await streamResponse({ model: "openai/gpt-6-astra", input: [{ role: "user", content }] });
    let text = "";
    for await (const ev of stream) if (ev.type === "response.output_text.delta") text += ev.delta;
    return { text };
  } catch (e) {
    console.error("explain", e);
    if (e instanceof GatewayError && e.httpStatus === 402) return { text: "", error: "Sin créditos de IA en el espacio de trabajo." };
    if (e instanceof GatewayError && e.httpStatus === 429) return { text: "", error: "Demasiadas consultas, probá en un minuto." };
    return { text: "", error: "No se pudo generar la explicación." };
  }
}
