import type { Analysis, Direction } from "./engine";

export type AiResult = { direction: Direction; confidence: number; reasoning: string; keyIndex: number };

/** Calls Gemini with the user's own keys; on quota/auth errors rotates to the next key. */
export async function askGemini(keys: string[], startIndex: number, model: string, pair: string, expiry: string, engine: Analysis | null, image: string | null, options?: { signal: AbortSignal; context: string }): Promise<AiResult> {
  const prompt = `Sos un trader experto en scalping de opciones binarias de muy corto plazo (1-5 min) sobre Crypto IDX en Binomo y Stockity: leés momentum, microestructura, barridos de liquidez, rechazos en soportes/resistencias y velas de agotamiento. Aun siendo scalper, solo das entrada con confianza >= 90%. Activo: ${pair}. Vencimiento: ${expiry}.
Lectura cuantitativa del motor local (velas cerradas, escala relativa en píxeles, no precios reales): ${engine ? JSON.stringify({ sesgo: engine.bias, confluencia: engine.confidence, regimen: engine.regime, precio: engine.price, soporte: engine.support, resistencia: engine.resistance, atr: engine.atr, filtros: engine.checks.map((c) => `${c.name}: ${c.detail}`) }) : "sin datos"}.
Contexto de temporalidades mayores de esta sesión: ${options?.context ?? "Sin revisión disponible"}. No compares niveles numéricos entre capturas de distinta escala. Si las temporalidades mayores no acompañan, ESPERAR. El porcentaje es confluencia estimada, no probabilidad verificada de ganar.
${image ? "Además tenés la captura del gráfico real de la plataforma: analizá velas, estructura, soportes/resistencias, barridos de liquidez, falsas rupturas e indicadores visibles. No inventes valores que no se ven." : ""}
Reglas: sé exigente. Solo devolvé COMPRA o VENTA si la confluencia es clara y tu confianza es >= 90. Ante cualquier duda, ESPERAR. Explicá en español, en 5-8 puntos breves, qué ves y por qué decidís eso.
Respondé SOLO JSON: {"direction":"COMPRA|VENTA|ESPERAR","confidence":0-100,"reasoning":"..."}`;
  const parts: unknown[] = [{ text: prompt }];
  if (image) parts.push({ inline_data: { mime_type: "image/jpeg", data: image } });
  let lastErr = "Sin claves configuradas";
  for (let n = 0; n < keys.length; n++) {
    const idx = (startIndex + n) % keys.length;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      ...(options ? { signal: options.signal } : {}),
      headers: { "Content-Type": "application/json", "x-goog-api-key": keys[idx] ?? "" },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1, responseMimeType: "application/json" } }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      lastErr = json?.error?.message ?? `Error ${res.status}`;
      if ([401, 403, 429].includes(res.status) || /quota|exhaust|billing|credit/i.test(lastErr)) continue;
      throw new Error(lastErr);
    }
    const text: string = json?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "{}";
    const p = JSON.parse(text.replace(/```json|```/g, ""));
    const dir: Direction = p.direction === "COMPRA" || p.direction === "VENTA" ? p.direction : "ESPERAR";
    return { direction: dir, confidence: Number(p.confidence) || 0, reasoning: String(p.reasoning ?? ""), keyIndex: idx };
  }
  throw new Error(`Todas las claves fallaron: ${lastErr}`);
}
