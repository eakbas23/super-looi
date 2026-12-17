import test from "node:test";
import assert from "node:assert/strict";
import { MUSTI_LOCAL_NL_CONFIG, MUSTI_PERSONA_PROMPT } from "../src/agent/prompts/musti-persona.js";

test("musti local NL config pins Dutch locale and local-only engines", () => {
  assert.equal(MUSTI_LOCAL_NL_CONFIG.locale, "nl-NL");
  assert.equal(MUSTI_LOCAL_NL_CONFIG.asr.language, "nl");
  assert.match(MUSTI_LOCAL_NL_CONFIG.llm.model, /Qwen2\.5-1\.5B/);
  assert.match(MUSTI_LOCAL_NL_CONFIG.tts.voice, /^nl_NL-/);
});

test("musti persona prompt is Dutch and names Musti", () => {
  assert.match(MUSTI_PERSONA_PROMPT, /Musti/);
  assert.match(MUSTI_PERSONA_PROMPT, /Nederlands/);
});
