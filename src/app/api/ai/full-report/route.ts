import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAIProvider } from "@/lib/ai/provider-factory";
import { StoredResult } from "@/lib/test-engine/results-store";
import { checkRateLimit } from "@/lib/ai/rate-limiter";

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get("x-forwarded-for") || "anonymous";
    const { allowed, retryAfterMs } = checkRateLimit(ip, 3, 60_000);
    if (!allowed) {
      return Response.json(
        { error: "Too many requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } }
      );
    }

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return Response.json({ error: "Login required" }, { status: 401 });
    }

    // Check access: user must have has_report = true
    const { data: plan } = await supabase
      .from("user_plans")
      .select("has_report")
      .eq("user_id", user.id)
      .single();

    if (!plan?.has_report) {
      return Response.json({ error: "Full report not included in your plan" }, { status: 402 });
    }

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
        const dims = r.result.dimensions
          .map((d) => `${d.name}: ${d.score}%`)
          .join(", ");
        const summary = ru ? r.result.summary.ru : r.result.summary.en;
        return `Тест: ${r.testSlug}\nРезультат: ${summary}\nПоказатели: ${dims}`;
      })
      .join("\n\n---\n\n");

    const systemPrompt = ru
      ? `Помоги человеку осмыслить результаты тестов. Это не диагноз, не клиническая оценка и не замена помощи специалиста.

Используй СТРОГО эти заголовки разделов (## уровень):

## Общий портрет
Кто этот человек, ключевые черты характера, внутренний мир, мотивация.

## Сильные стороны
Что развито хорошо, уникальные способности, ресурсы личности.

## Зоны роста
Что можно и стоит развить, конкретные ограничения и как с ними работать.

## Взаимосвязи черт личности
Как разные черты влияют друг на друга, синергии и противоречия.

## Карьера и призвание
Предположения о комфортных условиях и стиле работы только по относящимся к этому результатам. Не выбирай человеку профессию. Если данных о карьере нет, прямо укажи это и предложи вопрос для размышления.

## Отношения и коммуникация
Только те наблюдения об общении и отношениях, для которых есть соответствующие результаты. Не предполагай, что у человека есть партнёр или определённый тип отношений.

## Эмоциональный интеллект
Самосознание, управление эмоциями, эмпатия и социальные навыки — только если предоставленные тесты содержат соответствующие шкалы. Иначе прямо укажи, что данных для оценки этого раздела нет.

## Практические рекомендации
Предложи 3–5 небольших, безопасных и необязательных шагов для самонаблюдения или развития; каждый свяжи с конкретным результатом. Не обещай эффект. Если опоры для рекомендаций недостаточно, скажи об этом.

Пиши тепло и уважительно, без ярлыков. Опирайся на конкретные названия шкал и баллы, но не называй проценты клиническими нормами или процентилями. Для каждого вывода показывай основание и формулируй его как гипотезу, а не установленный факт. Если данных недостаточно для раздела, скажи об этом прямо и предложи вопрос для размышления вместо общих утверждений.
Не придумывай ответы на отдельные вопросы: они тебе не переданы. Не угадывай пол, возраст, профессию, семейный статус или события жизни. Не ставь диагнозы, не делай причинных выводов и не предписывай человеку карьеру или поведение.
В разделе о взаимосвязях сопоставляй результаты только при наличии опоры в переданных шкалах; отмечай, что это возможное сочетание, а не доказанная причинная связь.`
      : `Help the person reflect on their test results. This is not a diagnosis, clinical assessment, or substitute for professional support.

Use EXACTLY these section headers (## level):

## General Portrait
Who this person is, key personality traits, inner world, motivation.

## Strengths
What is well developed, unique abilities, personal resources.

## Growth Areas
What can and should be developed, specific limitations and how to work with them.

## Personality Trait Connections
How different traits influence each other, synergies and contradictions.

## Career & Purpose
Possible comfortable work conditions and style only when relevant results support them. Do not choose a career for the person. If career data is absent, say so and offer a reflection question.

## Relationships & Communication
Only observations about communication and relationships supported by relevant results. Do not assume the person has a partner or a particular relationship type.

## Emotional Intelligence
Self-awareness, emotion management, empathy, and social skills only if the supplied tests include relevant dimensions. Otherwise, state that there is not enough data for this section.

## Practical Recommendations
Offer 3–5 small, safe, optional steps for reflection or growth, each tied to a specific result. Do not promise outcomes. If there is not enough evidence, say so.

Write warmly and respectfully, without labels. Refer to specific dimension names and scores, but do not describe percentages as clinical norms or percentiles. Show the basis for each interpretation and phrase it as a possibility, not an established fact. If there is not enough information for a section, say so plainly and offer a reflection question instead of generic claims.
Do not invent answers to individual questions; they were not provided. Do not guess gender, age, profession, relationship status, or life events. Do not diagnose, infer causes, or prescribe a career or behavior.
In the section on connections, compare results only when the supplied dimensions support it; say that the pattern is a possibility, not a proven causal link.`;

    const userMessage = ru
      ? `Результаты тестов (переданы только краткие описания и баллы по шкалам; ответы на отдельные вопросы недоступны):\n\n${testSummaries}\n\nСоставь отчёт по указанным разделам, соблюдая ограничения и показывая основания каждого вывода.`
      : `Test results (only short summaries and dimension scores are provided; individual answers are unavailable):\n\n${testSummaries}\n\nWrite the report using the listed sections, following the limits and showing the basis for each interpretation.`;

    const aiProvider = createAIProvider("deepseek");
    const report = await aiProvider.analyze([
      { role: "system", content: systemPrompt },
      { role: "user", content: userMessage },
    ]);

    const savedAt = new Date().toISOString();
    await supabase
      .from("user_reports")
      .upsert(
        { user_id: user.id, content: report, locale, updated_at: savedAt },
        { onConflict: "user_id,locale" }
      );

    return Response.json({ report, savedAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: message }, { status: 500 });
  }
}
