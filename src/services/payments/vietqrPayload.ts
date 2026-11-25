// NAPAS 247 "VietQR" transfer payload (EMVCo merchant-presented QR), built locally so no third party sees the order.
const NAPAS_GUID = 'A000000727';
const SERVICE_TRANSFER_TO_ACCOUNT = 'QRIBFTTA';

const field = (id: string, value: string) => {
  if (value.length > 99) throw new Error(`QR field ${id} too long`);
  return id + String(value.length).padStart(2, '0') + value;
};

// CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), uppercase hex — as required by EMVCo field 63.
export function crc16ccitt(input: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(input, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function buildVietQrPayload(input: { bin: string; account: string; amount: number; content: string }): string {
  if (!/^[0-9]{6}$/.test(input.bin)) throw new Error('Invalid bank BIN');
  if (!/^[0-9]{6,19}$/.test(input.account)) throw new Error('Invalid bank account');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new Error('Invalid amount');
  if (!/^[A-Za-z0-9 ]{1,25}$/.test(input.content)) throw new Error('Invalid transfer content');
  const beneficiary = field('00', input.bin) + field('01', input.account);
  const merchant = field('00', NAPAS_GUID) + field('01', beneficiary) + field('02', SERVICE_TRANSFER_TO_ACCOUNT);
  const body = field('00', '01') + field('01', '12') + field('38', merchant) + field('53', '704') + field('54', String(input.amount))
    + field('58', 'VN') + field('62', field('08', input.content)) + '6304';
  return body + crc16ccitt(body);
}
