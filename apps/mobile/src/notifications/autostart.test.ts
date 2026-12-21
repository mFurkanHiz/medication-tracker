import { describe, expect, it } from 'vitest';
import { autostartVendor } from './autostart';

describe('which phones need the auto-launch note', () => {
  it('finds the owner\'s Huawei, as React Native reports it', () => {
    expect(autostartVendor('android', { Manufacturer: 'HUAWEI', Brand: 'HUAWEI' })).toBe('huawei');
  });

  it('groups each maker\'s brands together', () => {
    expect(autostartVendor('android', { Manufacturer: 'HONOR', Brand: 'HONOR' })).toBe('huawei');
    expect(autostartVendor('android', { Manufacturer: 'Xiaomi', Brand: 'Redmi' })).toBe('xiaomi');
    expect(autostartVendor('android', { Manufacturer: 'Xiaomi', Brand: 'POCO' })).toBe('xiaomi');
    expect(autostartVendor('android', { Manufacturer: 'OPPO', Brand: 'realme' })).toBe('other');
    expect(autostartVendor('android', { Manufacturer: 'OnePlus', Brand: 'OnePlus' })).toBe('other');
    expect(autostartVendor('android', { Manufacturer: 'vivo', Brand: 'iQOO' })).toBe('other');
  });

  it('matches on the brand when the manufacturer is someone else', () => {
    expect(autostartVendor('android', { Manufacturer: 'Foxconn', Brand: ' Xiaomi ' })).toBe('xiaomi');
  });

  it('says nothing on makers that deliver the boot broadcast as Android does', () => {
    expect(autostartVendor('android', { Manufacturer: 'Google', Brand: 'google' })).toBeNull();
    expect(autostartVendor('android', { Manufacturer: 'samsung', Brand: 'samsung' })).toBeNull();
  });

  it('says nothing off Android or without the constants', () => {
    expect(autostartVendor('ios', { Manufacturer: 'HUAWEI' })).toBeNull();
    expect(autostartVendor('android', null)).toBeNull();
    expect(autostartVendor('android', {})).toBeNull();
    expect(autostartVendor('android', { Manufacturer: 42 })).toBeNull();
  });
});
