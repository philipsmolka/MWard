'use strict';

/**
 * MAC address normalisation and lookup.
 *
 * Every vendor writes MAC addresses differently, for example:
 *   Cisco IOS          aabb.ccdd.eeff  or  AABB.CCDD.EEFF
 *   Cisco (mac-delim)  aa-bb-cc-dd-ee-ff
 *   HP / Aruba         aabbccddeeff (lower case, no separators)
 *   Extreme, MikroTik  AA:BB:CC:DD:EE:FF
 *   WiFi controllers   AA:BB:CC:DD:EE:FF:SsidName   (MAC plus suffix)
 *   some NAS devices   aabbccddeeff@realm.local     (MAC plus realm)
 *
 * Everything is reduced to a single canonical form: AA:BB:CC:DD:EE:FF.
 */

const CANONICAL_SEPARATOR = ':';

/**
 * Strict normalisation - the whole value has to be a MAC address.
 * Used for API input, where guessing is not welcome.
 */
function normalizeMac(input) {
  if (input instanceof Buffer) input = input.toString('utf8');
  if (typeof input !== 'string') return null;

  const hex = input.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12) return null;

  // Reject values where 12 hex characters happen to accumulate from letters of
  // regular text - "deadbeefcafe-label" also yields 12 characters after
  // filtering. Hence the rule that nothing but separators may be left over.
  if (!/^[0-9a-fA-F]{12}$/.test(input.replace(/[\s:.\-]/g, ''))) return null;

  return hex.match(/.{2}/g).join(CANONICAL_SEPARATOR);
}

/**
 * Patterns for a MAC embedded in a longer value.
 *
 * Two rules keep false positives away:
 *  - the separator has to be consistent (back-reference), so "PC-01 aa:bb:cc:dd:ee:ff"
 *    does not collapse into "01:AA:BB:CC:DD:EE";
 *  - the match has to start or end the value - vendor decorations are prefixes
 *    and suffixes (SSID, realm, host name), never a MAC in the middle.
 */
const MAC_CORES = [
  // pairs with a consistent separator: aa:bb:cc:dd:ee:ff, aa-bb-cc-dd-ee-ff
  '[0-9a-f]{2}([:\\-. ])(?:[0-9a-f]{2}\\1){4}[0-9a-f]{2}',
  // Cisco notation: aabb.ccdd.eeff
  '[0-9a-f]{4}([.\\-:])[0-9a-f]{4}\\1[0-9a-f]{4}',
  // no separators: aabbccddeeff
  '[0-9a-f]{12}',
];

const MAC_PATTERNS = MAC_CORES.flatMap((core) => [
  new RegExp(`^(?:${core})(?![0-9a-f])`, 'i'), // at the start of the value
  new RegExp(`(?<![0-9a-f])(?:${core})$`, 'i'), // at the end of the value
]);

/**
 * Lenient lookup - the value may carry a MAC next to other data.
 * Used for RADIUS attributes, where the convention depends on the switch vendor.
 */
function extractMac(input) {
  if (input instanceof Buffer) input = input.toString('utf8');
  if (typeof input !== 'string') return null;

  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1. Most common case: the whole value is a MAC address.
  const whole = normalizeMac(trimmed);
  if (whole) return whole;

  // 2. MAC with a realm or domain prefix: aabbccddeeff@realm, DOMAIN\aabbccddeeff
  for (const candidate of [trimmed.split('@')[0], trimmed.split('\\').pop()]) {
    const stripped = normalizeMac(candidate);
    if (stripped) return stripped;
  }

  // 3. MAC at the start or end: "AA:BB:CC:DD:EE:FF:SSID", "host/PC-01 aa:bb:cc:dd:ee:ff"
  for (const pattern of MAC_PATTERNS) {
    const match = trimmed.match(pattern);
    if (match) {
      const found = normalizeMac(match[0]);
      if (found) return found;
    }
  }

  return null;
}

function isValidMac(input) {
  return normalizeMac(input) !== null;
}

module.exports = { normalizeMac, extractMac, isValidMac };
