const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const prefix = "addr_test";
const prefixCodes = Array.from(prefix, (letter) => letter.charCodeAt(0));
const expandedPrefix = [...prefixCodes.map((code) => code >> 5), 0, ...prefixCodes.map((code) => code & 31)];

function checksum(values) {
  return [...expandedPrefix, ...values].reduce((check, value) => {
    const high = check >>> 25;
    check = ((check & 0x1ffffff) << 5) ^ value;
    return generators.reduce((result, generator, index) =>
      high & (1 << index) ? result ^ generator : result, check);
  }, 1);
}

export function demoAddress(marker) {
  return toTestnetAddress("60" + marker.toString(16).padStart(2, "0").repeat(28));
}

export function toTestnetAddress(hex) {
  if (typeof hex !== "string" || !/^(?:[0-9a-f]{2})+$/i.test(hex)) {
    throw new Error("Lace returned an invalid payment address.");
  }
  const bytes = hex.match(/../g).map((value) => Number.parseInt(value, 16));
  if ((bytes[0] & 15) !== 0) throw new Error("Select Cardano Preprod in Lace.");
  const bits = bytes.map((value) => value.toString(2).padStart(8, "0")).join("");
  const values = bits.match(/.{1,5}/g).map((value) => Number.parseInt(value.padEnd(5, "0"), 2));
  const check = checksum([...values, 0, 0, 0, 0, 0, 0]) ^ 1;
  const tail = Array.from({ length: 6 }, (_, index) => (check >>> (5 * (5 - index))) & 31);
  return prefix + "1" + [...values, ...tail].map((value) => alphabet[value]).join("");
}

export function isPaymentAddress(address) {
  if (!address.startsWith(prefix + "1")) return false;
  const values = Array.from(address.slice(prefix.length + 1), (letter) => alphabet.indexOf(letter));
  if (values.length < 8 || values.includes(-1) || checksum(values) !== 1) return false;

  const payload = values.slice(0, -6);
  const header = (payload[0] << 3) | (payload[1] >> 2);
  const size = Math.floor(payload.length * 5 / 8);
  const padding = payload.length * 5 - size * 8;
  const validPadding = padding < 5 && (payload.at(-1) & ((1 << padding) - 1)) === 0;
  return validPadding && (
    (header === 0x00 || header === 0x10) && size === 57
    || header === 0x40 && size >= 32 && size <= 48
    || header === 0x60 && size === 29
  );
}
