export type Hex = `0x${string}`;

const DIGITS = /* @__PURE__ */ Array.from({length: 256}, (_, i) =>
	i.toString(16).padStart(2, '0'),
);

export function toHex(bytes: Uint8Array): Hex {
	const parts: string[] = ['0x'];
	for (let i = 0; i < bytes.length; i += 32) {
		let part = '';
		const end = Math.min(i + 32, bytes.length);
		for (let j = i; j < end; j++) part += DIGITS[bytes[j]];
		parts.push(part);
	}
	return parts.join('') as Hex;
}

/** The digits of `hex`, without `0x`, in lower case. */
export const digits = (hex: string) =>
	(hex.startsWith('0x') || hex.startsWith('0X')
		? hex.slice(2)
		: hex
	).toLowerCase();

export function toBytes(hex: string): Uint8Array {
	const text = digits(hex);
	const out = new Uint8Array(text.length >> 1);
	for (let i = 0; i < out.length; i++)
		out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
	return out;
}
