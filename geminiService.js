const API_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY;

export const COACH_MODELS = {
  fast: 'gemini-3.5-flash-lite',
  pro: 'gemini-4-hydrogen',
};

const SCENE_GUIDANCE = {
  auto: 'Choose the strongest natural composition using rule of thirds, leading lines, symmetry, or dramatic light.',
  portrait: 'Optimize for a portrait: place the subject eyes near the upper third line, keep clean headroom, and avoid cutting off joints or chin.',
  landscape: 'Optimize for landscape: align the horizon cleanly on the upper or lower third, highlight foreground depth, and keep sweeping sky or terrain balanced.',
  street: 'Optimize for street photography: emphasize leading lines, architectural framing, strong light-and-shadow geometry, and subject separation.',
  flatlay: 'Optimize for a top-down flat-lay: center or neatly balance tabletop objects with even breathing room around all four edges.',
};

function clampBox2d(arr) {
  if (!Array.isArray(arr) || arr.length !== 4) return null;
  let [ymin, xmin, ymax, xmax] = arr.map((n) =>
    Math.max(0, Math.min(1000, Math.round(Number(n) || 0)))
  );
  if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
  if (xmin > xmax) [xmin, xmax] = [xmax, xmin];
  if (ymax - ymin < 60) {
    const midY = Math.round((ymin + ymax) / 2);
    ymin = Math.max(0, midY - 120);
    ymax = Math.min(1000, midY + 120);
  }
  if (xmax - xmin < 60) {
    const midX = Math.round((xmin + xmax) / 2);
    xmin = Math.max(0, midX - 120);
    xmax = Math.min(1000, midX + 120);
  }
  return [ymin, xmin, ymax, xmax];
}

function cleanAndParseJson(rawText) {
  const cleaned = String(rawText)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function callGeminiJson(model, systemPrompt, userText, base64Image, responseSchema, timeoutMs) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${API_KEY}`;

  const generationConfig = {
    responseMimeType: 'application/json',
    responseSchema,
  };

  if (model === COACH_MODELS.pro) {
    generationConfig.thinkingConfig = { thinkingLevel: 'low' };
  }

  const payload = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [
      {
        role: 'user',
        parts: [
          { text: userText },
          {
            inline_data: {
              mime_type: 'image/jpeg',
              data: base64Image,
            },
          },
        ],
      },
    ],
    generationConfig,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API ${res.status}: ${errText}`);
    }

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const textPart = parts.find((p) => typeof p.text === 'string' && !p.thought) || parts[0];
    const rawText = textPart?.text;
    if (!rawText) throw new Error('Empty response from Gemini');

    return cleanAndParseJson(rawText);
  } finally {
    clearTimeout(timer);
  }
}

export async function analyzeFrame(
  base64Image,
  aspectHint = '9:16 vertical portrait',
  mode = 'fast',
  scenePreset = 'auto'
) {
  if (!API_KEY) throw new Error('Missing EXPO_PUBLIC_GEMINI_API_KEY in .env');

  const sceneNote = SCENE_GUIDANCE[scenePreset] || SCENE_GUIDANCE.auto;
  const systemPrompt = `You are an expert photography composition coach looking through a live iPhone camera viewfinder.
The user is shooting in ${aspectHint} aspect ratio.
Scene focus: ${sceneNote}
Analyze the image and find the single most photogenic crop or composition inside the scene.
Return ONLY valid JSON matching the schema:
- box_2d: [ymin, xmin, ymax, xmax] normalized from 0 to 1000 representing the ideal framing rectangle. Its proportions MUST match the image's ${aspectHint} aspect ratio (between 350 and 750 in normalized 0..1000 coordinates).
- subject: 2 to 4 lowercase words naming the focal point.
- direction: one of "up", "down", "left", "right", "zoom_in", "zoom_out", or "hold".
- tip: a calm, concise 3 to 6 word photography cue.
- recommended_zoom: one of ".5x", "1x", "2x", "4x".`;

  const schema = {
    type: 'OBJECT',
    properties: {
      box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
      subject: { type: 'STRING' },
      direction: {
        type: 'STRING',
        enum: ['up', 'down', 'left', 'right', 'zoom_in', 'zoom_out', 'hold'],
      },
      tip: { type: 'STRING' },
      recommended_zoom: {
        type: 'STRING',
        enum: ['.5x', '1x', '2x', '4x'],
      },
    },
    required: ['box_2d', 'subject', 'direction', 'tip', 'recommended_zoom'],
  };

  const run = async (model, timeout) => {
    const parsed = await callGeminiJson(
      model,
      systemPrompt,
      `Find the best ${scenePreset} ${aspectHint} composition inside this frame.`,
      base64Image,
      schema,
      timeout
    );
    return {
      box_2d: clampBox2d(parsed.box_2d),
      subject: typeof parsed.subject === 'string' ? parsed.subject : 'focal point',
      direction: parsed.direction || 'hold',
      tip: typeof parsed.tip === 'string' ? parsed.tip : '',
      recommended_zoom: parsed.recommended_zoom || '1x',
    };
  };

  if (mode === 'pro') {
    try {
      return await run(COACH_MODELS.pro, 18000);
    } catch (proErr) {
      console.warn('Pro coach fallback to fast model:', proErr.message);
      return await run(COACH_MODELS.fast, 12000);
    }
  }
  return await run(COACH_MODELS.fast, 12000);
}

export async function critiquePhoto(base64Image, mode = 'fast') {
  if (!API_KEY) throw new Error('Missing EXPO_PUBLIC_GEMINI_API_KEY in .env');

  const systemPrompt = `You are a candid, sharp photography editor reviewing a photo just shot on an iPhone.
Score its composition, framing, and lighting honestly out of 10 (e.g. 7.8) and suggest a tighter/cleaner crop if it noticeably improves the shot.
Return ONLY valid JSON:
- score: number from 1.0 to 10.0 (one decimal place).
- verdict: 2 to 4 word headline (e.g. "Strong Leading Lines", "Slightly Off-Balance").
- strength: 1 short sentence on what works well.
- fix: 1 short, actionable sentence on how to improve it.
- crop_box_2d: [ymin, xmin, ymax, xmax] normalized 0..1000 for the improved Smart Crop. If the original framing is already optimal, return [0, 0, 1000, 1000].`;

  const schema = {
    type: 'OBJECT',
    properties: {
      score: { type: 'NUMBER' },
      verdict: { type: 'STRING' },
      strength: { type: 'STRING' },
      fix: { type: 'STRING' },
      crop_box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
    },
    required: ['score', 'verdict', 'strength', 'fix', 'crop_box_2d'],
  };

  const run = async (model, timeout) => {
    const parsed = await callGeminiJson(
      model,
      systemPrompt,
      'Review this photo and suggest a Smart Crop if it makes the composition stronger.',
      base64Image,
      schema,
      timeout
    );
    const numScore = Math.max(1, Math.min(10, Number(parsed.score) || 7.5));
    return {
      score: Number(numScore.toFixed(1)),
      verdict: typeof parsed.verdict === 'string' ? parsed.verdict : 'Solid Shot',
      strength: typeof parsed.strength === 'string' ? parsed.strength : '',
      fix: typeof parsed.fix === 'string' ? parsed.fix : '',
      crop_box_2d: clampBox2d(parsed.crop_box_2d) || [0, 0, 1000, 1000],
    };
  };

  if (mode === 'pro') {
    try {
      return await run(COACH_MODELS.pro, 18000);
    } catch {
      return await run(COACH_MODELS.fast, 12000);
    }
  }
  return await run(COACH_MODELS.fast, 12000);
}