import { describe, it, expect } from 'vitest';
import { liveContractSchema } from './live/ilias-contract';
const contract = {
  favourites: [{ id: 'kit:crs:100' }],
  pages: [
    {
      url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
      documents: [{ id: 'kit:file:200' }],
    },
  ],
};
describe('opt-in live KIT test boundaries', () => {
  it.each([
    'https://ilias.studium.kit.edu/goto.php/crs/100',
    'https://ilias.studium.kit.edu/goto.php/fold/101',
    'https://ilias.studium.kit.edu/goto.php/sess/102',
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ilRepositoryGUI&ref_id=100',
  ])('allows the explicitly requested read page %s', (url) => {
    expect(
      liveContractSchema.safeParse({
        ...contract,
        pages: [{ ...contract.pages[0], url }],
      }).success,
    ).toBe(true);
  });
  it.each([
    'https://evil.example/',
    'https://ilias.studium.kit.edu/goto.php/file/200',
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ilRepositoryGUI&ref_id=100&cmd=delete',
    'https://ilias.studium.kit.edu/goto.php/crs/100?download=1',
    'https://username:password@ilias.studium.kit.edu/goto.php/crs/100',
  ])('rejects downloads, write actions and unexpected hosts: %s', (url) => {
    expect(
      liveContractSchema.safeParse({
        ...contract,
        pages: [{ ...contract.pages[0], url }],
      }).success,
    ).toBe(false);
  });
  it('requires a real independently supplied expectation and a small read budget', () => {
    expect(
      liveContractSchema.safeParse({ ...contract, pages: [] }).success,
    ).toBe(false);
    expect(
      liveContractSchema.safeParse({
        ...contract,
        pages: Array(6).fill(contract.pages[0]),
      }).success,
    ).toBe(false);
  });
});
