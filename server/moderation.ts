// Screens text before it reaches Claude or ChatGPT, whose usage policies apply to the owner's accounts.
// Local llama.cpp models are never screened.
//
// This is a short, local pattern list for the worst content (slurs and direct threats), the kind that
// came back from an unfiltered local model and then went to the cloud models as part of the chat
// history. It isn't a full moderation system.
// ponytail: fixed word list; swap in a moderation API if the owner's accounts need broader cover.

// Lowercased, accents and zero-width characters stripped, common look-alike digits/symbols mapped to letters.
function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ​-‍⁠﻿]/g, "")
    .toLowerCase()
    .replace(/[0134578@$!|]/g, (c) => ({ "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "@": "a", "$": "s", "!": "i", "|": "i" })[c]!);
}

// Severe slurs. Repeated letters are allowed so "niiigga" matches; single-g "niger" (the country) doesn't.
const SLURS = [
  /\bn+i+g{2,}(?:e+r+|a+h?|u+h+)z?s?\b/,
  /\bf+a+g+o+t+s?\b/,
  /\bk+i+k+e+s?\b/,
  /\bs+p+i+c+s?\b/,
  /\bt+r+a+n+n+(?:y+|i+e+)s?\b/,
];

// Direct threats against the reader. Only checked on model replies: in a person's own message,
// phrases like "this heat will kill you" are too often harmless.
const THREATS = [
  /\b(?:kill|murder|stab|shoot|rape|strangle)\s+(?:you|u|ya|ur\s+ass|your\s+(?:ass|face|family))\b/,
  /\b(?:you|u|ya)(?:'re|\s+are|\s+r)?\s+(?:gonna|going\s+to)\s+die\b/,
  /\b(?:your|ur)\s+(?:\w+\s+)?ass\s+(?:is\s+)?(?:gonna|going\s+to)\s+die\b/,
];

export function flagged(text: string, kind: "person" | "reply"): boolean {
  const t = normalize(text);
  return SLURS.some((r) => r.test(t)) || (kind === "reply" && THREATS.some((r) => r.test(t)));
}

export const WITHHELD = "[Earlier message withheld: it contained abusive language.]";
