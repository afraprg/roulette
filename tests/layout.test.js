import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout, boardSize } from '../src/ui/layout.js';
import { BET_CATALOG, getBet } from '../src/bets.js';

for (const o of ['horizontal', 'vertical']) {
  test(`${o} layout: every legal bet has exactly one clickable position`, () => {
    const items = buildLayout(o);
    const ids = items.map((i) => i.betId);
    assert.equal(ids.length, BET_CATALOG.size);
    assert.equal(new Set(ids).size, BET_CATALOG.size);
    const { w, h } = boardSize(o);
    for (const it of items) {
      assert.ok(it.rect.x >= -0.5 && it.rect.y >= -0.5 && it.rect.x + it.rect.w <= w + 0.5 && it.rect.y + it.rect.h <= h + 0.5, it.betId);
    }
  });

  test(`${o} layout: line and corner spots do not overlap each other`, () => {
    const spots = buildLayout(o).filter((i) => i.kind === 'spot');
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) {
        const a = spots[i].rect;
        const b = spots[j].rect;
        const overlap = a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
        assert.ok(!overlap, `${spots[i].betId} overlaps ${spots[j].betId}`);
      }
    }
  });

  test(`${o} layout: each spot sits on the border of exactly the numbers it covers`, () => {
    const items = buildLayout(o);
    const cells = new Map(items.filter((i) => i.kind === 'cell' || i.kind === 'zero').map((i) => [i.n, i.rect]));
    const touches = (r, p) => p.x >= r.x - 1e-9 && p.x <= r.x + r.w + 1e-9 && p.y >= r.y - 1e-9 && p.y <= r.y + r.h + 1e-9;
    for (const it of items.filter((i) => i.kind === 'spot')) {
      const bet = getBet(it.betId);
      const touched = [...cells].filter(([, r]) => touches(r, it.anchor)).map(([n]) => n).sort((a, b) => a - b);
      if (bet.type === 'street' || bet.type === 'sixline' || bet.type === 'firstfour') {
        // Streets, six lines and first four sit on the outer edge of the layout, touching
        // only the outer-row numbers (and 0) of the group they cover.
        assert.ok(touched.every((n) => bet.numbers.includes(n)) && touched.length >= 1, `${bet.id}: ${touched}`);
      } else {
        assert.deepEqual(touched, [...bet.numbers], bet.id);
      }
    }
  });
}
