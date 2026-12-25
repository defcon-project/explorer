import { describe, expect, it } from 'vitest';
import { addLabelsFrom, canBeNamed, cleanLabel, labelsFile, MAX_LABELS, ownLabel, readLabels, setLabel } from '../../client/src/utils/ownLabels';

const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const PRO_TX = 'ab'.repeat(32);

describe('the text of a label', () => {
  it('is one line without surrounding space, at most 40 characters', () => {
    expect(cleanLabel('  Cold \t\n  wallet ')).toBe('Cold wallet');
    expect(cleanLabel('x'.repeat(50))).toBe('x'.repeat(40));
    // Characters, not halves of them: an emoji is one.
    expect(cleanLabel('🚀'.repeat(41))).toBe('🚀'.repeat(40));
    expect(cleanLabel(`${'x'.repeat(39)} y`)).toBe('x'.repeat(39));
    // Cut inside an emoji of three: what is left has no joiner waiting for the rest.
    expect(cleanLabel(`${'x'.repeat(38)}👩\u200D🚀`)).toBe(`${'x'.repeat(38)}👩`);
  });

  it('has nothing in it that cannot be seen but changes how the page reads', () => {
    // A mark that turns the text after it around, a zero-width space, a control character.
    expect(cleanLabel('Safe\u202Eelif\u200B\u0007')).toBe('Safeelif');
    expect(cleanLabel('Cold \u200B wallet')).toBe('Cold wallet');
    const unseen = [0x00, 0x1b, 0x7f, 0x9f, 0x61c, 0x200b, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff, 0xd800, 0xdfff];
    for (const code of unseen) expect([code.toString(16), cleanLabel(`Sa${String.fromCharCode(code)}fe`)]).toEqual([code.toString(16), 'Safe']);
    // White space of any kind, a line break too, is one space.
    for (const space of ['\n', '\t', '\u00A0', '\u2028', '\u3000']) expect(cleanLabel(`Cold${space}wallet`)).toBe('Cold wallet');
    expect(cleanLabel('\u2066\u200E')).toBe('');
    // Letters and signs that are drawn as nothing.
    for (const nothing of ['\u3164', '\u2800\u2800', '\u115F\u1160', '\uFFA0']) expect(cleanLabel(nothing)).toBe('');
    expect(cleanLabel('\u3164A')).toBe('\u3164A');
    // The joiner inside an emoji stays; alone it is nothing to see.
    expect(cleanLabel('👩\u200D🚀 crew')).toBe('👩\u200D🚀 crew');
    expect(cleanLabel('\u200D')).toBe('');
  });

  it('keeps letters of every script, in one form', () => {
    expect(cleanLabel('Hideg tárca')).toBe('Hideg tárca');
    expect(cleanLabel('ta\u0301rca')).toBe('tárca');
    expect(cleanLabel('冷たい財布')).toBe('冷たい財布');
  });
});

describe('saved labels', () => {
  it('are read by address and proTxHash; anything else is dropped', () => {
    const labels = readLabels({
      [ADDRESS]: ' Cold wallet ', [PRO_TX.toUpperCase()]: 'Node 3', 'not-an-id': 'x', XGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ: 'x', [`${ADDRESS}0`]: 'zero is not in base58',
      [`D${'1'.repeat(30)}`]: '   ', [`D${'2'.repeat(30)}`]: 7,
    });
    expect([...labels]).toEqual([[ADDRESS, 'Cold wallet'], [PRO_TX, 'Node 3']]);
    // A key that means something else to an object is an odd key like any other.
    expect(readLabels(JSON.parse('{"__proto__":"x","constructor":"x"}')).size).toBe(0);
    for (const damaged of [undefined, null, 'text', 5, [['a', 'b']]]) expect(readLabels(damaged).size).toBe(0);
  });

  it('are at most 200', () => {
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, n) => [n.toString(16).padStart(64, '0'), `Node ${n}`]));
    expect(readLabels(many).size).toBe(MAX_LABELS);
  });

  it('are given to addresses and masternodes only', () => {
    const notOnes = ['not-an-address', '', `${ADDRESS}0`, 'ab'.repeat(20), `X${ADDRESS.slice(1)}`];
    for (const id of notOnes) expect([id, setLabel(id, 'Typo'), ownLabel(id)]).toEqual([id, 'invalid', null]);
    expect([setLabel(ADDRESS, 'Cold wallet'), setLabel(PRO_TX.toUpperCase(), 'Node 3')]).toEqual(['saved', 'saved']);
    expect([ownLabel(ADDRESS), ownLabel(PRO_TX)]).toEqual(['Cold wallet', 'Node 3']);
    // A page of one kind does not take the other for its own.
    expect([canBeNamed(ADDRESS, 'address'), canBeNamed(PRO_TX, 'address'), canBeNamed(PRO_TX.toUpperCase(), 'masternode'), canBeNamed(ADDRESS, 'masternode')]).toEqual([true, false, true, false]);
  });

  it('are counted from a file only where they are new or changed', () => {
    setLabel(ADDRESS, 'Cold wallet');
    setLabel(PRO_TX, 'Node 3');
    expect(addLabelsFrom(labelsFile(new Map([[ADDRESS, 'Cold wallet'], [PRO_TX, 'Node 4']])))).toEqual({ added: 1, left: 0 });
    expect(ownLabel(PRO_TX)).toBe('Node 4');
    expect(addLabelsFrom(labelsFile(new Map([[ADDRESS, 'Cold wallet']])))).toEqual({ added: 0, left: 0 });
  });

  it('are loaded from a file as long as there is room, and it says how many were left out', () => {
    for (const id of [ADDRESS, PRO_TX]) setLabel(id, '');
    const node = (n: number) => n.toString(16).padStart(64, '0');
    const file = (from: number, to: number, name = 'Node') => labelsFile(new Map(Array.from({ length: to - from }, (_, i) => [node(from + i), `${name} ${from + i}`])));
    // More than there is room for at all.
    expect(addLabelsFrom(file(0, 300))).toEqual({ added: 200, left: 100 });
    expect([ownLabel(node(0)), ownLabel(node(199)), ownLabel(node(200))]).toEqual(['Node 0', 'Node 199', null]);
    expect(addLabelsFrom(file(0, 300))).toEqual({ added: 0, left: 100 });
    // A full list still takes a new name for one that has a name already, by hand and from a file.
    expect([setLabel(node(7), 'By hand'), ownLabel(node(7)), setLabel(node(7), 'Node 7')]).toEqual(['saved', 'By hand', 'saved']);
    expect(addLabelsFrom(file(198, 202, 'Renamed'))).toEqual({ added: 2, left: 2 });
    expect([ownLabel(node(199)), ownLabel(node(200))]).toEqual(['Renamed 199', null]);
    // Room for some of them: the first ones of the file.
    for (let n = 150; n < 200; n += 1) setLabel(node(n), '');
    expect(addLabelsFrom(file(300, 400))).toEqual({ added: 50, left: 50 });
    expect([ownLabel(node(349)), ownLabel(node(350))]).toEqual(['Node 349', null]);
    expect(setLabel(ADDRESS, 'One more')).toBe('full');
    for (let n = 0; n < 400; n += 1) setLabel(node(n), '');
    expect(setLabel(ADDRESS, 'One more')).toBe('saved');
  });

  it('are not taken from a file that holds none', () => {
    const before = ownLabel(ADDRESS);
    for (const labels of [undefined, null, [], 'text', {}, { 'not-an-id': 'x' }, { [ADDRESS]: '  ' }]) {
      expect([labels, addLabelsFrom(JSON.stringify({ kind: 'deftrack-own-labels', version: 1, labels }))]).toEqual([labels, null]);
    }
    for (const text of ['', 'null', '[]', '{"labels":{}}']) expect([text, addLabelsFrom(text)]).toEqual([text, null]);
    // Nor from a file of something else, even if it looks alike.
    for (const kind of [undefined, 'other-labels']) expect(addLabelsFrom(JSON.stringify({ kind, version: 1, labels: { [ADDRESS]: 'Not mine' } }))).toBeNull();
    expect(ownLabel(ADDRESS)).toBe(before);
  });

  it('come back from the file they were written to', () => {
    const labels = new Map([[ADDRESS, 'Cold "wallet"'], [PRO_TX, 'Node 3']]);
    const file = JSON.parse(labelsFile(labels));
    expect(file).toMatchObject({ kind: 'deftrack-own-labels', version: 1 });
    expect(readLabels(file.labels)).toEqual(labels);
  });
});
