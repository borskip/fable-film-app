// Unit-tests voor de rekenregels van de tips (geen netwerk, geen database).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confidence, aggregateRec, recScale, popularityPenalty, tasteThreshold, sequelCheck, pick } from '../src/rank.js';

test('confidence: groeit met oordelen, gezien-zonder-oordeel telt deels', () => {
  assert.equal(confidence(0, 0), 0);
  assert.ok(Math.abs(confidence(15) - 0.5) < 1e-9);
  assert.ok(confidence(0, 200) > 0.8, 'importlijst van 200 gezien = al redelijk profiel');
  assert.ok(confidence(0, 200) < confidence(200, 0));
});

test('aggregateRec: afnemende meerwaarde, negatief telt op', () => {
  assert.equal(aggregateRec([]), 0);
  assert.equal(aggregateRec([2]), 2);
  // tien keer "lijkt op" met 1 is minder dan 3,5x één keer — vroeger was het 10x
  const blockbuster = aggregateRec(Array(10).fill(1));
  assert.ok(blockbuster < 3.5 && blockbuster > 3);
  assert.ok(aggregateRec([2, -0.6]) < 2);
});

test('recScale: uitschieter drukt de rest niet plat', () => {
  const vals = [...Array(19).fill(1), 50];
  assert.equal(recScale(vals), 1);
  assert.equal(recScale([]), 1);
  assert.equal(recScale([-1, 0]), 1);
});

test('popularityPenalty: nul voor nieuwe gebruiker of niche, begrensd voor blockbuster', () => {
  assert.equal(popularityPenalty(30000, 0), 0);
  assert.equal(popularityPenalty(800, 0.9), 0);
  assert.equal(popularityPenalty(null, 0.9), 0);
  const big = popularityPenalty(40000, 0.9);
  assert.ok(big > 0.15 && big <= 0.2);
});

test('tasteThreshold: geleidelijk, geen sprong', () => {
  assert.equal(tasteThreshold(0), -0.2);
  assert.ok(Math.abs(tasteThreshold(0.5) - 0.35) < 1e-9);
  assert.ok(Math.abs(tasteThreshold(0.9, true) - 0.9) < 1e-9);
  assert.ok(tasteThreshold(0.2) > tasteThreshold(0.1) && tasteThreshold(0.2) < tasteThreshold(0.3));
});

test('sequelCheck: begin bij het begin, vervolg op favoriet, afgekeurde reeks', () => {
  const parts = [{ id: 1, title: 'Deel 1', release_date: '2001-01-01' }, { id: 2, title: 'Deel 2', release_date: '2002-01-01' },
    { id: 3, title: 'Deel 3', release_date: '2004-01-01' }, { id: 4, title: 'Deel 4', release_date: '2999-01-01' }];
  assert.deepEqual(sequelCheck(1, parts, new Map()), { adjust: 0, reason: null }, 'eerste deel is prima');
  assert.equal(sequelCheck(3, parts, new Map([[1, 2]])).adjust, -0.8, 'deel 2 nog niet gezien');
  const r = sequelCheck(2, parts, new Map([[1, 2]]));
  assert.equal(r.adjust, 0.6); assert.match(r.reason, /Vervolg op Deel 1/);
  assert.equal(sequelCheck(2, parts, new Map([[1, null]])).adjust, 0, 'gezien zonder oordeel: neutraal');
  assert.equal(sequelCheck(3, parts, new Map([[1, 1], [2, -1]])).adjust, -1, 'reeks afgekeurd');
  assert.equal(sequelCheck(9, [], new Map()).adjust, 0, 'onbekende reeks');
});

test('pick: één per reeks, genres en seeds gespreid', () => {
  const m = (id, genres, extra = {}) => ({ type: 'movie', id, genres, ...extra });
  const list = [m(1, [28], { collection: 10 }), m(2, [28], { collection: 10 }), m(3, [35, 28]), m(4, [18]), m(5, [28, 12])];
  assert.deepEqual(pick(list, 5, null, { perGenre: 2 }).map((c) => c.id), [1, 3, 4], 'tweede deel van reeks en derde actiefilm vallen af');
  const seed = { type: 'movie', id: 99 };
  assert.deepEqual(pick([m(1, [1], { seed }), m(2, [2], { seed }), m(3, [3])], 3, null, { perSeed: 1 }).map((c) => c.id), [1, 3]);
  const used = new Set(['movie:1']);
  assert.deepEqual(pick([m(1, [1]), m(2, [2])], 2, used).map((c) => c.id), [2]);
  assert.ok(used.has('movie:2'));
});

