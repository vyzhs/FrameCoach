const API_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY;

export const COACH_MODELS = {
  fast: 'gemini-3.5-flash-lite',
  pro: 'gemini-4-hydrogen',
};

function parseCoachJson(rawText) {
  const cleaned = String(rawText)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = JSON.parse(cleaned);

  if (Array.isArray(parsed.box_2d) && parsed.box_2d.length === 4) {
    let [ymin, xmin, ymax, xmax] = parsed.box_2d.map((n) =>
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
    parsed.box_2d = [ymin, xmin, ymax, xmax];
  }

  return {
    box_2d: parsed.box_2d,
    subject: typeof parsed.subject === 'string' ? parsed.subject : 'focal point',
    direction: parsed.direction || 'hold',
    tip: typeof parsed.tip === 'string' ? parsed.tip : '',
    recommended_zoom: parsed.recommended_zoom || '1x',
  };
}

async function requestModel(model, base64Image, aspectHint, timeoutMs) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${API_KEY}`;

  const systemPrompt = `You are an expert photography composition coach looking through a live iPhone camera viewfinder.
The user is shooting in ${aspectHint} aspect ratio.
Analyze the image and find the single most photogenic crop or composition inside the scene (using rule of thirds, leading lines, symmetry, or dramatic light).
Return ONLY valid JSON matching the schema:
- box_2d: [ymin, xmin, ymax, xmax] normalized from 0 to 1000 representing the ideal framing rectangle. Its proportions MUST match the image's ${aspectHint} aspect ratio (i.e. (xmax - xmin) and (ymax - ymin) should be roughly equal in normalized 0..1000 coordinates, between 350 and 750).
- subject: 2 to 4 lowercase words naming the focal point (e.g. "lit shed corner", "sunset clouds", "vintage armchair").
- direction: one of "up", "down", "left", "right", "zoom_in", "zoom_out", or "hold".
- tip: a calm, concise 3 to 6 word photography cue (e.g. "beautiful light, stay there", "zoom in on the chair").
- recommended_zoom: one of ".5x", "1x", "2x", "4x".`;

  const generationConfig = {
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      properties: {
        box_2d: {
          type: 'ARRAY',
          items: { type: 'INTEGER' },
        },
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
    },
  };

  if (model === COACH_MODELS.pro) {
    generationConfig.thinkingConfig = { thinkingLevel: 'low' };
  }

  const payload = {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: [
      {
        role: 'user',
        parts: [
          { text: `Find the best ${aspectHint} composition inside this frame.` },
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

    return parseCoachJson(rawText);
  } finally {
    clearTimeout(timer);
  }
}

export async function analyzeFrame(
  base64Image,
  aspectHint = '9:16 vertical portrait',
  mode = 'fast'
) {
  if (!API_KEY) {
    throw new Error('Missing EXPO_PUBLIC_GEMINI_API_KEY in .env');
  }

  if (mode === 'pro') {
    try {
      return await requestModel(COACH_MODELS.pro, base64Image, aspectHint, 18000);
    } catch (proErr) {
      console.warn('Pro coach fallback to fast model:', proErr.message);
      return await requestModel(COACH_MODELS.fast, base64Image, aspectHint, 12000);
    }
  }

  return await requestModel(COACH_MODELS.fast, base64Image, aspectHint, 12000);
}