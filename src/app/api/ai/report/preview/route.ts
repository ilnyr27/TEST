import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAIProvider } from "@/lib/ai/provider-factory";
import { StoredResult } from "@/lib/test-engine/results-store";
import { checkRateLimit } from "@/lib/ai/rate-limiter";

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get("x-forwarded-for") || "anonymous";
    const { allowed, retryAfterMs } = checkRateLimit(ip, 5, 60_000);
    if (!allowed) {
      return Response.json(
        { error: "Too many requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } }
      );
    }

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: "Login required" }, { status: 401 });

    const body = await request.json();
    const { locale = "ru", results = [] } = body as {
      locale: "ru" | "en";
      results: StoredResult[];
    };

    if (results.length === 0) {
      return Response.json({ error: "No test results provided" }, { status: 400 });
    }

    const ru = locale === "ru";
    const testSummaries = results
      .map((r) => {
        const dims = r.result.dimensions.map((d) => `${d.name}: ${d.score}%`).join(", ");
        const summary = ru ? r.result.summary.ru : r.result.summary.en;
        return `Тест: ${r.testSlug}\nРезультат: ${summary}\nПоказатели: ${dims}`;
      })
      .join("\n\n---\n\n");

    const systemPrompt = ru
      ? `Помоги человеку осмыслить результаты тестов. Это не диагноз и не оценка личности.
Напиши 3–4 абзаца, опираясь только на переданные сводки и названия шкал с баллами: объясни 2–3 заметных результата и осторожно сравни их, только если данные для этого есть.
Для каждого вывода назови его основание. Отделяй данные теста от возможной интерпретации словами «это может говорить» или «возможно». Не утверждай, что знаешь конкретные ответы человека: они тебе не переданы. Не угадывай его возраст, пол, профессию, отношения или жизненные события; не делай диагнозов и причинных выводов.
Если данных недостаточно, скажи об этом прямо. Заверши одним конкретным вопросом для саморефлексии, связанным с результатами. Не добавляй заголовок.`
      : `Help the person reflect on their test results. This is not a diagnosis or a judgment of their personality.
Write 3–4 paragraphs using only the supplied summaries and dimension names with scores: explain 2–3 notable results and cautiously compare them only when the data supports it.
Name the evidence for each interpretation. Distinguish test data from possibilities using wording such as "may suggest". Do not claim to know the person's individual answers; they were not provided. Do not guess age, gender, profession, relationship status, or life events; do not diagnose or infer causes.
If there is not enough information, say so plainly. End with one specific self-reflection question tied to the results. Do not add a heading.`;

    const userMessage = ru
      ? `Результаты тестов (переданы только краткие описания и баллы по шкалам; ответы на отдельные вопросы недоступны):\n\n${testSummaries}\n\nНапиши общий портрет по правилам выше.`
      : `Test results (only short summaries and dimension scores are provided; individual answers are unavailable):\n\n${testSummaries}\n\nWrite the general portrait following the rules above.`;

    const aiProvider = createAIProvider("deepseek");
    const preview = await aiProvider.analyze([
      { role: "system", content: systemPrompt },
      { role: "user", content: userMessage },
    ]);

    return Response.json({ preview });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: message }, { status: 500 });
  }
}
