// Constant-time comparison for Workers and Node (SECURITY §6).

/** Seen through this type because Workers' typings always declare it and Node lacks it. */
interface MaybeTimingSafe {
  timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean;
}

/** Constant-time XOR comparison; used where `crypto.subtle.timingSafeEqual` is missing (Node). */
export function xorEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/**
 * True when the two byte arrays are equal, in time that depends only on their length.
 * Arrays of different lengths are unequal at once (only the lengths are revealed).
 */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  // Workers have it natively; Node's WebCrypto does not.
  const subtle = crypto.subtle as unknown as MaybeTimingSafe;
  return subtle.timingSafeEqual === undefined
    ? xorEqual(a, b)
    : subtle.timingSafeEqual.call(crypto.subtle, a, b);
}
