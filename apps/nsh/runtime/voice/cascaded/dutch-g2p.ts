/**
 * Rule-based Dutch grapheme-to-phoneme conversion for Piper voices.
 *
 * Sherpa-onnx v2 removed its built-in espeak-ng frontend, and the external
 * piper-phonemize library is GPL and was not approved for bundling. Dutch
 * spelling is phonemic enough for a deterministic approximation: this module
 * emits the IPA codepoints the nl_NL Piper voices were trained with
 * (espeak "nl" conventions, including primary stress and vowel length).
 * It is an approximation — loanwords and names can miss — so callers keep a
 * system-TTS fallback when synthesis fails.
 */

const EXCEPTIONS: Readonly<Record<string, string>> = {
  het: "ɦət", een: "ən", de: "də", ik: "ɪk", mijn: "mɛi̯n", zijn: "zɛi̯n",
  bij: "bɛi̯", hij: "ɦɛi̯", wij: "ʋɛi̯", zij: "zɛi̯", mij: "mɛi̯", jij: "jɛi̯",
  dit: "dɪt", dat: "dɑt", wat: "ʋɑt", was: "ʋɑs", van: "vɑn", aan: "aːn",
  maar: "maːr", naar: "naːr", waar: "ʋaːr", daar: "daːr", haar: "ɦaːr",
  voor: "voːr", door: "doːr", over: "oːvər", onder: "ɔndər", tegen: "teːɣə",
  tussen: "tʏsə", zonder: "zɔndər", omdat: "ɔmdɑt", vandaag: "vɑndaːx",
  morgen: "mɔrɣə", goedemorgen: "ɣudəmɔrɣə", dankjewel: "dɑŋkjəʋɛl",
  alsjeblieft: "ɑlsjəblift", natuurlijk: "natyːrlək", misschien: "mɪsxɪn",
  eigenlijk: "ɛi̯ɣələk", bijvoorbeeld: "bəvoːrbɛlt", nederland: "neːdərlɑnt",
  nederlands: "neːdərlɑnts", musti: "mʏsti", emre: "ɛmrə", paşa: "paʃa",
  pasa: "paʃa", tankstation: "tɛŋkstɑʃɔn", telefoon: "teːləfoːn",
  computer: "kɔmpjuːtər", internet: "ɪntərnɛt", okay: "oːkeː", oké: "oːkeː",
  hoe: "ɦu", wie: "ʋi", nu: "ny", ja: "jaː", nee: "neː", goed: "ɣut",
  heel: "ɦeːl", veel: "veːl", meer: "meːr", weer: "ʋeːr", eerst: "eːrst",
  leuk: "løːk", huis: "ɦœʏs", thuis: "tœʏs", tijd: "tɛi̯t",
  werk: "ʋɛrk", school: "sxoːl", kind: "kɪnt", kinderen: "kɪndərə",
  vrouw: "vrɑu", man: "mɑn", dag: "dɑx", nacht: "nɑxt", licht: "lɪxt",
  zeggen: "zɛɣə", liggen: "lɪɣə", vragen: "vraːɣə", helpen: "ɦɛlpə",
  werken: "ʋɛrkə", praten: "praːtə", luisteren: "lœʏstərə",
  begrijpen: "bəɣrɛi̯pə", verstaan: "vərstaːn", spreken: "spreːkə",
  denken: "dɛŋkə", weten: "ʋeːtə", kunnen: "kʏnə", willen: "ʋɪlə",
  moeten: "mutə", mogen: "moːɣə", zullen: "zʏlə", hebben: "ɦɛbə",
  worden: "ʋɔrdə", komen: "koːmə", gaan: "ɣaːn", staan: "staːn",
  zien: "zin", doen: "dun", laten: "laːtə", maken: "maːkə",
  kleine: "klɛi̯nə", grote: "ɣroːtə", nieuwe: "niuʋə", oude: "ɑudə",
  andere: "ɑndərə", eerste: "eːrstə", tweede: "tʋeːdə",
  beetje: "beːtjə", even: "eːvə", altijd: "ɑltɛi̯t", nooit: "noːit",
  soms: "sɔms", vaak: "vaːk", graag: "ɣraːx", snel: "snɛl",
  langzaam: "lɑŋzaːm", rustig: "rʏstəx", moeilijk: "muilək",
  makkelijk: "mɑkələk", belangrijk: "bəlɑŋrɛi̯k", gezellig: "ɣəzɛləx",
  verjaardag: "vərjaːrdɑx", gefeliciteerd: "ɣəfeːlisiteːrt",
  schiedam: "sxidɑm", rotterdam: "rɔtərdɑm", kajos: "kaːjɔs",
};

const ONES = ["nul", "een", "twee", "drie", "vier", "vijf", "zes", "zeven", "acht", "negen"];
const TEENS = ["tien", "elf", "twaalf", "dertien", "veertien", "vijftien", "zestien", "zeventien", "achttien", "negentien"];
const TENS = ["", "", "twintig", "dertig", "veertig", "vijftig", "zestig", "zeventig", "tachtig", "negentig"];

function numberToDutchWords(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 9999) return String(value);
  const n = Math.floor(value);
  if (n < 10) return ONES[n]!;
  if (n < 20) return TEENS[n - 10]!;
  if (n < 100) {
    const rest = n % 10;
    return rest === 0 ? TENS[Math.floor(n / 10)]! : `${ONES[rest]}en${TENS[Math.floor(n / 10)]}`;
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rest = n % 100;
    const head = hundreds === 1 ? "honderd" : `${ONES[hundreds]}honderd`;
    return rest === 0 ? head : `${head}${numberToDutchWords(rest)}`;
  }
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  const head = thousands === 1 ? "duizend" : `${ONES[thousands]}duizend`;
  return rest === 0 ? head : `${head}${numberToDutchWords(rest)}`;
}

const VOWEL_GRAPHEMES = [
  "eeuw", "ieuw", "aai", "ooi", "oei", "aa", "ee", "oo", "uu", "ie", "oe",
  "eu", "ui", "ei", "ij", "au", "ou", "ai", "oi", "a", "e", "i", "o", "u", "y",
] as const;

const FIXED_VOWELS: Readonly<Record<string, string>> = {
  eeuw: "eːu", ieuw: "iu", aai: "aːi", ooi: "oːi", oei: "ui",
  aa: "aː", ee: "eː", oo: "oː", uu: "y", ie: "i", oe: "u",
  eu: "øː", ui: "œʏ", ei: "ɛi̯", ij: "ɛi̯", au: "ɑu", ou: "ɑu",
  ai: "ɑi", oi: "ɔi",
};

const LONG_SINGLE: Readonly<Record<string, string>> = {
  a: "aː", e: "eː", i: "i", o: "oː", u: "y", y: "i",
};
const SHORT_SINGLE: Readonly<Record<string, string>> = {
  a: "ɑ", e: "ɛ", i: "ɪ", o: "ɔ", u: "ʏ", y: "ɪ",
};

const UNSTRESSED_PREFIXES = ["be", "ge", "ver", "ont", "er", "her"];

function isVowelChar(ch: string): boolean {
  return "aeiouy".includes(ch);
}

/** Length of the consonant cluster starting at `index` (0 when a vowel follows). */
function consonantClusterLength(word: string, index: number): number {
  let n = 0;
  while (index + n < word.length && !isVowelChar(word[index + n]!) && word[index + n] !== "ë" && word[index + n] !== "ï") {
    n++;
  }
  return n;
}

function vowelAt(word: string, index: number): string | undefined {
  for (const grapheme of VOWEL_GRAPHEMES) {
    if (word.startsWith(grapheme, index)) return grapheme;
  }
  return undefined;
}

/**
 * Phonemize one Dutch word (lowercase, letters only) to IPA without stress.
 * `stressedSyllable` is the 0-based vowel-group index that carries stress;
 * single vowels outside it reduce where Dutch does (mainly e -> schwa).
 */
function phonemizeWord(word: string): string {
  const exception = EXCEPTIONS[word];
  if (exception) return exception;

  // Count vowel groups to decide stress and reduction.
  const vowelStarts: number[] = [];
  for (let i = 0; i < word.length;) {
    const v = vowelAt(word, i);
    if (v) { vowelStarts.push(i); i += v.length; } else i++;
  }
  let stressed = 0;
  for (const prefix of UNSTRESSED_PREFIXES) {
    if (word.startsWith(prefix) && vowelStarts.length > 1 && word.length > prefix.length + 2) {
      stressed = 1;
      break;
    }
  }
  // -eren / -elen / -enen endings: stress stays on the stem vowel.
  if (/(eren|elen|enen)$/.test(word) && vowelStarts.length > 2) stressed = 0;

  let out = "";
  let vowelIndex = -1;
  let i = 0;
  const atWordEnd = (idx: number) => idx >= word.length;

  while (i < word.length) {
    const rest = word.slice(i);
    const isFinal = (len: number) => atWordEnd(i + len);

    // Multi-letter consonant graphemes first.
    if (rest.startsWith("sch")) {
      // Final -isch is pronounced -is.
      out += isFinal(3) ? "s" : "sx";
      i += 3;
      continue;
    }
    if (rest.startsWith("ch")) { out += "x"; i += 2; continue; }
    if (rest.startsWith("ng")) {
      out += isFinal(2) || !isVowelChar(word[i + 2] ?? "") ? "ŋ" : "ŋ";
      i += 2;
      continue;
    }
    if (rest.startsWith("nk")) { out += "ŋk"; i += 2; continue; }
    if (rest.startsWith("qu")) { out += "kʋ"; i += 2; continue; }
    if (rest.startsWith("tj") && isFinal(2)) { out += "tjə"; i += 2; continue; }

    const vowel = vowelAt(word, i);
    if (vowel) {
      vowelIndex++;
      const isStressed = vowelIndex === stressed;
      const after = i + vowel.length;
      const cluster = consonantClusterLength(word, after);
      const openSyllable = atWordEnd(after) || (cluster === 1 && after + 1 < word.length);
      // Final -en / -e reduction.
      if (vowel === "e" && !isStressed) {
        out += "ə";
        i += 1;
        // Swallow a final n after schwa (-en ending).
        if (word[i] === "n" && isFinal(1) && word.length > 3) i += 1;
        continue;
      }
      const fixed = FIXED_VOWELS[vowel];
      if (fixed) {
        out += fixed;
      } else if (openSyllable || (vowel === "e" && word[after] === "r" && cluster <= 2)) {
        out += LONG_SINGLE[vowel]!;
      } else {
        out += SHORT_SINGLE[vowel]!;
      }
      i += vowel.length;
      continue;
    }

    const ch = word[i]!;
    const next = word[i + 1] ?? "";
    switch (ch) {
      case "g": {
        const devoiced = isFinal(1) || (next !== "" && !"aeiouy".includes(next) && next !== "r" && next !== "l");
        out += devoiced ? "x" : "ɣ";
        break;
      }
      case "v": out += isFinal(1) ? "f" : "v"; break;
      case "z": out += isFinal(1) ? "s" : "z"; break;
      case "d": out += isFinal(1) ? "t" : "d"; break;
      case "b": out += isFinal(1) ? "p" : "b"; break;
      case "w": out += "ʋ"; break;
      case "j": out += "j"; break;
      case "r": out += "r"; break;
      case "c": out += "eiy".includes(next) ? "s" : "k"; break;
      case "x": out += "ks"; break;
      case "ë": out += "ɛ"; vowelIndex++; break;
      case "ï": out += "i"; vowelIndex++; break;
      case "é": out += "eː"; vowelIndex++; break;
      case "è": out += "ɛ"; vowelIndex++; break;
      case "á": out += "aː"; vowelIndex++; break;
      case "ó": out += "oː"; vowelIndex++; break;
      case "ú": out += "y"; vowelIndex++; break;
      case "ç": out += "s"; break;
      case "ş": out += "ʃ"; break;
      case "ğ": break;
      case "ı": out += "ɯ"; vowelIndex++; break;
      case "ö": out += "øː"; vowelIndex++; break;
      case "ü": out += "y"; vowelIndex++; break;
      default:
        if (/[bcdfghklmnpqrstv]/.test(ch)) {
          // Collapse doubled consonants (they only close the syllable).
          if (!(next === ch && !"aeiouy".includes(next))) out += ch === "q" ? "k" : ch;
        }
        break;
    }
    i++;
  }
  return out;
}

function addStress(ipa: string, word: string): string {
  if (EXCEPTIONS[word]) {
    // Exceptions carry no stress mark; Piper handles short words fine, but a
    // mark on the first vowel helps longer ones.
    if (ipa.length < 5) return ipa;
  }
  const vowelChars = "aɑeɛiɪoɔuʏyøœə";
  let vowelGroups = 0;
  let stressedGroup = 0;
  for (const prefix of UNSTRESSED_PREFIXES) {
    if (word.startsWith(prefix) && word.length > prefix.length + 2) { stressedGroup = 1; break; }
  }
  for (let i = 0; i < ipa.length; i++) {
    if (vowelChars.includes(ipa[i]!)) {
      if (vowelGroups === stressedGroup) {
        // Stress mark goes before the syllable onset: walk back over the
        // consonants that belong to this syllable (at most two).
        let onset = i;
        let walked = 0;
        while (onset > 0 && walked < 2 && !vowelChars.includes(ipa[onset - 1]!) && ipa[onset - 1] !== " ") {
          onset--;
          walked++;
          if (onset === 0) break;
        }
        return `${ipa.slice(0, onset)}ˈ${ipa.slice(onset)}`;
      }
      vowelGroups++;
      while (i + 1 < ipa.length && (vowelChars.includes(ipa[i + 1]!) || ipa[i + 1] === "ː" || ipa[i + 1] === "̯")) i++;
    }
  }
  return ipa;
}

function normalizeText(text: string): string {
  return text
    .replace(/€\s*(\d+(?:[.,]\d+)?)/g, "$1 euro")
    .replace(/(\d+)[.,](\d+)/g, (_m, a: string, b: string) => `${numberToDutchWords(Number(a))} komma ${[...b].map((d) => numberToDutchWords(Number(d))).join(" ")}`)
    .replace(/\d+/g, (m) => numberToDutchWords(Number(m)))
    .replace(/%/g, " procent")
    .replace(/&/g, " en ")
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'");
}

/** Phonemize Dutch text to an IPA string (sentences keep their punctuation). */
export function phonemizeDutchToString(text: string): string {
  const normalized = normalizeText(text);
  const tokens = normalized.match(/[A-Za-zÀ-ÖØ-öø-ÿĀ-ſ]+|[^\sA-Za-zÀ-ÖØ-öø-ÿĀ-ſ]/g) ?? [];
  const parts: string[] = [];
  for (const token of tokens) {
    if (/^[A-Za-zÀ-ÖØ-öø-ÿĀ-ſ]+$/.test(token)) {
      const word = token.toLowerCase();
      parts.push(addStress(phonemizeWord(word), word));
    } else if (".,!?;:".includes(token)) {
      parts.push(token);
    } else if (token === "-") {
      parts.push("-");
    }
    // Other symbols are dropped; Piper tokens do not cover them.
  }
  return parts.join(" ").replace(/\s+([.,!?;:])/g, "$1").trim();
}

/**
 * Phonemize Dutch text to sherpa-onnx phoneme codepoints, one sub-array per
 * sentence. Empty result means the text had nothing speakable.
 */
export function phonemizeDutch(text: string): number[][] {
  const ipa = phonemizeDutchToString(text);
  if (!ipa) return [];
  const sentences = ipa
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => [...sentence.trim()].map((ch) => ch.codePointAt(0)!))
    .filter((sentence) => sentence.length > 0);
  return sentences;
}
