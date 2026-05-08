const express = require("express");
const multer = require("multer");
const Anthropic = require("@anthropic-ai/sdk");
const path = require("path");

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("❌ ANTHROPIC_API_KEY 환경변수가 설정되지 않았습니다.");
  console.error("   PowerShell: $env:ANTHROPIC_API_KEY = \"sk-ant-...\"");
  process.exit(1);
}

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

/* ── JSON 추출: 마크다운 코드블록 및 일반 JSON 모두 처리 ── */
function extractJson(text) {
  // 1) ```json ... ``` 또는 ``` ... ``` 코드블록 우선 추출
  const codeBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlock) {
    try { return JSON.parse(codeBlock[1].trim()); } catch {}
  }

  // 2) 텍스트에서 { } 범위 직접 추출 (중첩 괄호 정확하게 처리)
  const start = text.indexOf("{");
  if (start !== -1) {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(text.slice(start, i + 1)); } catch {}
          break;
        }
      }
    }
  }

  // 3) 전체 텍스트를 JSON으로 시도
  try { return JSON.parse(text.trim()); } catch {}

  return null;
}

function classifyError(err) {
  const msg = String(err?.message || "");
  if (err?.status === 401 || msg.includes("authentication") || msg.includes("API key"))
    return "API 키가 올바르지 않습니다. ANTHROPIC_API_KEY를 확인해주세요.";
  if (err?.status === 429)
    return "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.";
  if (err?.status === 529 || msg.includes("overloaded"))
    return "서버가 일시적으로 혼잡합니다. 잠시 후 다시 시도해주세요.";
  if (err?.status === 400)
    return "잘못된 요청입니다. 재료를 다시 선택해주세요.";
  return "서버 오류가 발생했습니다. 다시 시도해주세요.";
}

/* ── API 상태 확인 ─────────────────────────────────────────────── */
app.get("/health", async (req, res) => {
  try {
    await client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 10,
      messages: [{ role: "user", content: "hi" }],
    });
    res.json({ status: "ok" });
  } catch (err) {
    res.status(500).json({ status: "error", message: classifyError(err) });
  }
});

/* ── 이미지 분석 ────────────────────────────────────────────────── */
app.post("/analyze-image", upload.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "이미지가 없습니다" });

  const base64 = req.file.buffer.toString("base64");
  let mediaType = req.file.mimetype;
  if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(mediaType)) {
    mediaType = "image/jpeg";
  }

  try {
    const message = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
            {
              type: "text",
              text:
                "이 사진에서 보이는 식재료를 모두 한국어로 나열해주세요.\n" +
                "반드시 아래 JSON 형식으로만 응답하세요:\n" +
                '{"ingredients": ["재료1", "재료2", "재료3"]}\n\n' +
                "식재료가 없으면:\n" +
                '{"ingredients": [], "message": "식재료를 찾을 수 없습니다"}',
            },
          ],
        },
      ],
    });

    const raw = message.content[0].text;
    console.log("[analyze-image] 응답:", raw.slice(0, 200));

    const result = extractJson(raw);
    if (result && Array.isArray(result.ingredients)) return res.json(result);
    return res.json({ ingredients: [], message: "재료 인식에 실패했습니다" });
  } catch (err) {
    console.error("[analyze-image 오류]", err?.status, err?.message);
    return res.status(500).json({ error: classifyError(err) });
  }
});

/* ── 레시피 추천 ────────────────────────────────────────────────── */
app.post("/get-recipes", async (req, res) => {
  const ingredients = req.body.ingredients || [];
  if (ingredients.length === 0) return res.status(400).json({ error: "재료를 선택해주세요" });

  const ingredientsText = ingredients.join(", ");
  console.log("[get-recipes] 재료:", ingredientsText);

  const prompt = `다음 재료들로 만들 수 있는 한국 요리 레시피 3가지를 추천해주세요.
일부 재료만 사용해도 됩니다.

재료: ${ingredientsText}

아래 JSON 형식으로만 응답하세요. JSON 외 텍스트 없이 JSON만 출력하세요.

{
  "recipes": [
    {
      "name": "요리명",
      "emoji": "이모지",
      "difficulty": "쉬움",
      "time": "20",
      "servings": "2",
      "description": "요리 소개",
      "all_ingredients": ["재료1 2개", "재료2 1큰술"],
      "steps": ["1. 단계", "2. 단계", "3. 단계", "4. 단계", "5. 단계"],
      "tip": "요리 팁"
    }
  ]
}`;

  try {
    const message = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 4096,
      messages: [{ role: "user", content: prompt }],
    });

    const raw = message.content[0].text;
    console.log("[get-recipes] 응답 앞부분:", raw.slice(0, 300));

    const result = extractJson(raw);
    if (result && Array.isArray(result.recipes) && result.recipes.length > 0) {
      console.log("[get-recipes] 성공:", result.recipes.map((r) => r.name).join(", "));
      return res.json(result);
    }

    console.error("[get-recipes] JSON 파싱 실패. 전체 응답:\n", raw);
    return res.status(500).json({ error: "레시피 파싱에 실패했습니다. 다시 시도해주세요." });
  } catch (err) {
    console.error("[get-recipes 오류]", err?.status, err?.message);
    return res.status(500).json({ error: classifyError(err) });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`🧊 냉장고를 부탁해 서버 실행 중: http://localhost:${PORT}`);
  console.log(`   API 상태 확인: http://localhost:${PORT}/health`);
});
