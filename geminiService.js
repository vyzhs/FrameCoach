const API_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY;
const MODEL = 'gemini-3.5-flash-lite';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;

export async function analyzeFrame(base64Image, aspectHint = '9:16 vertical portrait') {
  if (!API_KEY) {
    throw new Error('Missing EXPO_PUBLIC_GEMINI_API_KEY in .env');
  }

  const systemPrompt = `You are an expert photography composition coach looking through a live iPhone camera viewfinder.
The user is shooting in ${aspectHint} aspect ratio.
Analyze the image and find the single most photogenic crop or composition inside the scene (using rule of thirds, leading lines, symmetry, or dramatic light).
Return ONLY valid JSON matching the schema:
- box_2d: [ymin, xmin, ymax, xmax] normalized from 0 to 1000 representing the ideal framing rectangle. Its proportions MUST match the image's ${aspectHint} aspect ratio (i.e. (xmax - xmin) and (ymax - ymin) should be roughly equal in normalized 0..1000 coordinates, between 350 and 750).
- subject: 2 to 4 lowercase words naming the focal point (e.g. "lit shed corner", "sunset clouds", "vintage armchair").
- direction: one of "up", "down", "left", "right", "zoom_in", "zoom_out", or "hold".
- tip: a calm, concise 3 to 6 word photography cue (e.g. "beautiful light, stay there", "zoom in on the chair").
- recommended_zoom: one of ".5x", "1x", "2x", "4x".`;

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
    generationConfig: {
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
    },
  };

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Empty response from Gemini');

  return JSON.parse(rawText);
}