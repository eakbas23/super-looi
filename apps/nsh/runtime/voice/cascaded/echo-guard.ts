export const ASSISTANT_ECHO_COOLDOWN_MS = 900;
export const ASSISTANT_ECHO_TRANSCRIPT_WINDOW_MS = 15_000;

const DUTCH_STOP_WORDS = new Set([
  "aan", "als", "bij", "dat", "de", "deze", "die", "dit", "door", "dus", "een", "en", "er",
  "haar", "heb", "heeft", "het", "hier", "hij", "hoe", "hun", "ik", "in", "is", "je", "kan",
  "kun", "maar", "met", "mijn", "naar", "niet", "nog", "nu", "om", "onder", "op", "over",
  "te", "tegen", "toen", "tussen", "u", "uit", "van", "voor", "waar", "waarom", "wanneer",
  "was", "wat", "wel", "wie", "wij", "wil", "zal", "zijn", "zonder", "zou",
]);

function normalizeEchoText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\bmoest die\b/g, "musti")
    .replace(/\bmoestie\b/g, "musti");
}

function echoTokens(text: string): string[] {
  const normalized = normalizeEchoText(text);
  return normalized ? normalized.split(/\s+/) : [];
}

function contentTokens(text: string): string[] {
  return echoTokens(text).filter((token) => !DUTCH_STOP_WORDS.has(token));
}

function longestCommonSubsequenceLength(left: readonly string[], right: readonly string[]): number {
  let previous = new Array<number>(right.length + 1).fill(0);
  for (const leftToken of left) {
    const current = new Array<number>(right.length + 1).fill(0);
    for (let i = 0; i < right.length; i++) {
      current[i + 1] = leftToken === right[i]
        ? previous[i]! + 1
        : Math.max(previous[i + 1]!, current[i]!);
    }
    previous = current;
  }
  return previous[right.length]!;
}

/**
 * Detects a transcript that is the assistant's own recently spoken text coming
 * back through the microphone. Partial echoes and one or two Whisper word
 * errors still match; a new sentence that merely shares a few words does not.
 */
export function isLikelyEchoTranscript(transcript: string, spokenText: string): boolean {
  const transcriptTokens = echoTokens(transcript);
  const spokenTokens = echoTokens(spokenText);
  if (transcriptTokens.length === 0 || spokenTokens.length === 0) return false;

  const normalizedTranscript = transcriptTokens.join(" ");
  const normalizedSpoken = spokenTokens.join(" ");
  if (transcriptTokens.length >= 2 && normalizedSpoken.includes(normalizedTranscript)) return true;

  const transcriptContent = contentTokens(transcript);
  const spokenContent = contentTokens(spokenText);
  if (transcriptContent.length < 3 || spokenContent.length < 3) return false;

  const matched = longestCommonSubsequenceLength(transcriptContent, spokenContent);
  if (matched < 3) return false;
  const transcriptCoverage = matched / transcriptContent.length;
  const spokenCoverage = matched / spokenContent.length;

  if (transcriptCoverage >= 0.9) return true;
  if (transcriptCoverage >= 0.68 && spokenCoverage >= 0.35) return true;
  return spokenCoverage >= 0.85 &&
    transcriptCoverage >= 0.5 &&
    transcriptContent.length <= spokenContent.length * 1.35;
}

/**
 * Background noise / echo tails Whisper sometimes transcribes as fragments
 * like "L.10": no real word of two or more letters. Those must not start a
 * turn (and must not barge-in over a running answer). Short real answers
 * ("Ja", "Hoi", "Oké") pass.
 */
export function isLikelyNoiseTranscript(transcript: string): boolean {
  const tokens = echoTokens(transcript);
  return !tokens.some((token) => /^[a-z]{2,}$/.test(token));
}

/**
 * Half-duplex guard for local system TTS, whose audio has no render reference
 * in the software AEC path. Speech and the short tail after it cannot start a
 * barge-in or a new user turn; the transcript check catches delayed ASR.
 */
export class AssistantEchoGuard {
  private activeTurnId: string | undefined;
  private speechActive = false;
  private speechStartedAtMs = 0;
  private speechEndedAtMs = 0;
  private guardUntilMs = 0;
  private spokenText = "";

  noteSystemUtteranceStarted(turnId: string, text: string, nowMs = Date.now()): void {
    if (this.activeTurnId !== turnId) {
      this.activeTurnId = turnId;
      this.spokenText = "";
      this.speechStartedAtMs = nowMs;
      this.speechEndedAtMs = 0;
    }
    this.speechActive = true;
    this.guardUntilMs = 0;
    const spoken = text.trim();
    if (spoken) this.spokenText += `${this.spokenText ? " " : ""}${spoken}`;
  }

  noteSystemUtteranceDone(nowMs = Date.now()): void {
    if (!this.activeTurnId && !this.spokenText) return;
    this.speechActive = false;
    this.speechEndedAtMs = nowMs;
    this.guardUntilMs = Math.max(this.guardUntilMs, nowMs + ASSISTANT_ECHO_COOLDOWN_MS);
  }

  noteTurnEnded(turnId: string, nowMs = Date.now()): void {
    if (this.activeTurnId !== turnId) return;
    this.activeTurnId = undefined;
    if (this.speechActive || this.speechEndedAtMs > 0) {
      this.speechActive = false;
      this.speechEndedAtMs = this.speechEndedAtMs || nowMs;
      this.guardUntilMs = Math.max(this.guardUntilMs, nowMs + ASSISTANT_ECHO_COOLDOWN_MS);
    }
  }

  isGuarding(activeTurnId: string | undefined, nowMs = Date.now()): boolean {
    return this.speechActive ||
      (activeTurnId !== undefined && activeTurnId === this.activeTurnId) ||
      nowMs < this.guardUntilMs;
  }

  shouldSuppressUtterance(
    utteranceStartedAtMs: number,
    utteranceEndedAtMs: number,
    activeTurnId: string | undefined,
    nowMs = Date.now(),
  ): boolean {
    if (this.isGuarding(activeTurnId, nowMs)) return true;
    if (!this.speechStartedAtMs || !this.guardUntilMs) return false;
    return utteranceStartedAtMs < this.guardUntilMs &&
      utteranceEndedAtMs > this.speechStartedAtMs;
  }

  matchesRecentEcho(transcript: string, nowMs = Date.now()): boolean {
    if (!this.spokenText) return false;
    if (!this.speechActive && this.speechEndedAtMs > 0 &&
      nowMs - this.speechEndedAtMs > ASSISTANT_ECHO_TRANSCRIPT_WINDOW_MS) {
      return false;
    }
    return isLikelyEchoTranscript(transcript, this.spokenText);
  }

  clear(): void {
    this.activeTurnId = undefined;
    this.speechActive = false;
    this.speechStartedAtMs = 0;
    this.speechEndedAtMs = 0;
    this.guardUntilMs = 0;
    this.spokenText = "";
  }
}
