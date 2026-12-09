// test/history-range.test.js — the History Range grammar and its resolution over a lineage. Pure functions:
// the lineage entries are written by hand and `intervalOf` is a stub that answers `{ from, to, covers }` for a member,
// so no Source and no Store is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_RANGE_PATTERN, atMost, formatAddress, formatBlockRange, formatResolvedRange,
  isRowRange, parseHistoryRange, rangeHoldsRow, rangeMeetsBlock, resolveHistoryRange,
} from '../lib/history-range.js';
import { labelHistorySources } from '../lib/turn.js';

const entry = (sessionId, sourceLocator) => (
  { sessionId, sourceLocator, sourceLabel: sourceLocator, handoffId: 1, window: { after: null, through: Number.MAX_SAFE_INTEGER } });

// S2 and S3 are two members of one session, so one log: S2 holds the rows of its Epoch through 884, S3 those of the next
// from 900, and the rows between, the tail of the handoff S2 made, are no member's.
const LINEAGE = [
  entry('a', '/t/a.jsonl'),   // S1
  entry('b', '/t/b.jsonl'),   // S2
  entry('b', '/t/b.jsonl'),   // S3
  entry('c', '/t/c.jsonl'),   // S4
  entry('d', '/t/d.jsonl'),   // S5
  entry('e', '/t/e.jsonl'),   // S6
];
const ALL = { from: -Infinity, to: Infinity };
const INTERVALS = {
  S1: { ...ALL, covers: { from: 1, to: 3 } },
  S2: { from: -Infinity, to: 884, covers: { from: 1, to: 882 } },
  S3: { from: 900, to: Infinity, covers: { from: 900, to: 4063 } },
  S4: { ...ALL, covers: { from: 1, to: 2 } },
  S5: { ...ALL, covers: { from: 1, to: 7 } },
  S6: { ...ALL, covers: { from: 1, to: 4063 } },
};

// An `intervalOf` stub: it records the labels it was asked about and answers like the reader would, or throws for a
// member it holds no interval for.
const intervalsFrom = (table) => {
  const intervalOf = async (member) => {
    intervalOf.calls.push(member.label);
    if (!Object.hasOwn(table, member.label)) throw new Error(`unreadable ${member.label}`);
    return table[member.label];
  };
  intervalOf.calls = [];
  return intervalOf;
};
const resolveOver = (text, lineage = LINEAGE, table = INTERVALS) => {
  const intervalOf = intervalsFrom(table);
  return resolveHistoryRange(parseHistoryRange(text), labelHistorySources(lineage), intervalOf);
};
// What a resolved end shows: its label and row, `null` for a bare end.
const shown = (resolved) => [resolved.from.label, resolved.from.row, resolved.to.label, resolved.to.row];

const VALID = [
  'S2', 'S2:880', 'S2-S6', 'S2:880-900', 'S2:880-S2:900', 'S2:880-S6:4063', 'S2:880-S6', 'S2-S6:4063', 'S0', 'S12:7',
];
const INVALID = [
  '', 's2', 'S', 'S2:', 'S2-', '-S2', 'S2:-5', 'S-2', 'S2:880-', 'S2:880 -S6', ' S2', 'S2 ', 'S2\n', 'S2 - S6',
  'S2:880-S6:4063-S7', 'S2:880-900-1000', 'S2-5', 'S2:880:5', 'S2,S3', 'S2:8.5', 'S2:+5', 'S2:0x10', 'S2:880-s6',
  'S2:880-S6:', '2:880', 'S2:880-S6 ', 'S２',
];

test('parse: 一端的三种写法 —— 裸标签、单独一行、简写与完整形等价', () => {
  assert.deepEqual(parseHistoryRange('S2'), { from: { label: 'S2', row: null }, to: { label: 'S2', row: null } });
  assert.deepEqual(parseHistoryRange('S2:880'), { from: { label: 'S2', row: 880 }, to: { label: 'S2', row: 880 } });
  assert.deepEqual(parseHistoryRange('S2:880-900'), { from: { label: 'S2', row: 880 }, to: { label: 'S2', row: 900 } });
  assert.deepEqual(parseHistoryRange('S2:880-900'), parseHistoryRange('S2:880-S2:900'));
  // 解出的标签与 labelHistorySources 给的写法一致，前导零不造出另一个标签
  assert.deepEqual(parseHistoryRange('S02:007'), parseHistoryRange('S2:7'));
});

test('parse: 两端落在不同成员，各自是完整地址或裸标签，混用按各端自己的意思取', () => {
  assert.deepEqual(parseHistoryRange('S2:880-S6:4063'), { from: { label: 'S2', row: 880 }, to: { label: 'S6', row: 4063 } });
  assert.deepEqual(parseHistoryRange('S2-S6'), { from: { label: 'S2', row: null }, to: { label: 'S6', row: null } });
  assert.deepEqual(parseHistoryRange('S2:880-S6'), { from: { label: 'S2', row: 880 }, to: { label: 'S6', row: null } });
  assert.deepEqual(parseHistoryRange('S2-S6:4063'), { from: { label: 'S2', row: null }, to: { label: 'S6', row: 4063 } });
});

test('parse: 语法不合一律得 null —— 空、小写 s、缺行号、负号、多余空白与多余片段、非字符串', () => {
  for (const text of INVALID) assert.equal(parseHistoryRange(text), null, JSON.stringify(text));
  for (const value of [undefined, null, 5, {}, ['S2']]) assert.equal(parseHistoryRange(value), null);
});

test('HISTORY_RANGE_PATTERN: 与解析器对每个形状给同一判定 —— 宿主的参数校验不比解析宽也不比它窄', () => {
  for (const text of VALID) {
    assert.notEqual(parseHistoryRange(text), null, text);
    assert.equal(HISTORY_RANGE_PATTERN.test(text), true, text);
  }
  for (const text of INVALID) assert.equal(HISTORY_RANGE_PATTERN.test(text), false, JSON.stringify(text));
});

test('format: 地址、块头与解析后的范围 —— 块头恒为 S{k}:{a}-{b}，其余取最短的原样可读回的写法', () => {
  assert.equal(formatAddress('S2', 880), 'S2:880');
  assert.equal(formatBlockRange('S2', 880, 900), 'S2:880-900');
  assert.equal(formatBlockRange('S2', 5, 5), 'S2:5-5');
  const canonical = {
    S2: 'S2', 'S2:880': 'S2:880', 'S2:880-900': 'S2:880-900', 'S2:880-S2:900': 'S2:880-900', 'S2-S2': 'S2',
    'S2:880-S2:880': 'S2:880', 'S2:880-S6:4063': 'S2:880-S6:4063', 'S2-S6': 'S2-S6', 'S2:880-S6': 'S2:880-S6',
    'S2-S6:4063': 'S2-S6:4063', 'S2-S2:50': 'S2-S2:50', 'S2:50-S2': 'S2:50-S2', 'S2:900-5': 'S2:900-5',
  };
  for (const [text, formatted] of Object.entries(canonical)) {
    assert.equal(formatResolvedRange(parseHistoryRange(text)), formatted, text);
  }
});

test('format: parse(format(x)) 往返 —— 每个输出的形状都被 parseHistoryRange 原样读回', () => {
  for (const text of VALID) {
    const range = parseHistoryRange(text);
    assert.deepEqual(parseHistoryRange(formatResolvedRange(range)), range, text);
  }
  assert.deepEqual(parseHistoryRange(formatAddress('S4', 12)), parseHistoryRange('S4:12'));
  assert.deepEqual(parseHistoryRange(formatBlockRange('S4', 12, 30)), parseHistoryRange('S4:12-S4:30'));
  assert.deepEqual(parseHistoryRange(formatBlockRange('S4', 12, 12)), parseHistoryRange('S4:12'));
});

test('resolve: 裸 S{k} 只是该成员自己的段 —— 同一会话的另一个成员的块不在内，也不问区间', async () => {
  const intervalOf = intervalsFrom(INTERVALS);
  const resolved = await resolveHistoryRange(parseHistoryRange('S3'), labelHistorySources(LINEAGE), intervalOf);
  assert.deepEqual(shown(resolved), ['S3', null, 'S3', null]);
  assert.equal(rangeMeetsBlock(resolved, 2, 1, 4063), true);
  assert.equal(rangeMeetsBlock(resolved, 1, 1, 4063), false);   // S2 reads the same log, its blocks are its own
  assert.equal(rangeMeetsBlock(resolved, 3, 1, 2), false);
  assert.equal(rangeHoldsRow(resolved, 2, 900), true);
  assert.equal(rangeHoldsRow(resolved, 1, 900), false);
  assert.deepEqual(intervalOf.calls, []);
});

test('resolve: 行号落在同日志另一个成员的区间里不报错 —— 输出标签换成实际成员，两个方向各一例', async () => {
  const later = await resolveOver('S2:1200');
  assert.deepEqual(shown(later), ['S3', 1200, 'S3', 1200]);
  assert.equal(formatResolvedRange(later), 'S3:1200');
  assert.equal(later.from.index, 2);
  const earlier = await resolveOver('S3:880');
  assert.deepEqual(shown(earlier), ['S2', 880, 'S2', 880]);
  assert.equal(earlier.from.index, 1);
  // 两端各自判定：同一个写出来的成员里，一端留在原成员，一端换到后一个成员
  assert.equal(formatResolvedRange(await resolveOver('S2:880-900')), 'S2:880-S3:900');
});

test('resolve: 区间边界 —— from 与 to 含端点，区间之外的下一行不属于它', async () => {
  assert.deepEqual(shown(await resolveOver('S3:884')), ['S2', 884, 'S2', 884]);
  await assert.rejects(resolveOver('S2:885'), { code: 'row_unplaced' });
  await assert.rejects(resolveOver('S3:899'), { code: 'row_unplaced' });
  assert.deepEqual(shown(await resolveOver('S2:900')), ['S3', 900, 'S3', 900]);
  assert.deepEqual(shown(await resolveOver('S2:4063')), ['S3', 4063, 'S3', 4063]);
});

test('resolve: 两个成员的区间之间的行不属于任何一个，不借最近的成员，也不钳到最近的行实体', async () => {
  // 884 之后是 S2 交接的尾巴，900 之前是 S3 的起点：885 到 899 无人持有
  for (const text of ['S2:890', 'S3:890', 'S3:885', 'S2:899']) {
    await assert.rejects(resolveOver(text), (error) => {
      assert.equal(error.code, 'row_unplaced');
      assert.equal(error.row, Number(text.split(':')[1]));
      return true;
    });
  }
  await assert.rejects(resolveOver('S3:890'), (error) => {
    assert.deepEqual({ label: error.label, covers: error.covers }, { label: 'S3', covers: { from: 900, to: 4063 } });
    return true;
  });
  await assert.rejects(resolveOver('S2:880-S2:890'), { code: 'row_unplaced' });   // 止端也一样
  await assert.rejects(resolveOver('S2:890-S2:900'), { code: 'row_unplaced' });   // 起端也一样
});

test('resolve: 两端落在不同成员、不同日志，逐端解析；混用的一端不问区间', async () => {
  assert.deepEqual(shown(await resolveOver('S2:880-S6:4063')), ['S2', 880, 'S6', 4063]);
  const intervalOf = intervalsFrom(INTERVALS);
  const mixed = await resolveHistoryRange(parseHistoryRange('S2:880-S6'), labelHistorySources(LINEAGE), intervalOf);
  assert.deepEqual(shown(mixed), ['S2', 880, 'S6', null]);
  assert.deepEqual([...new Set(intervalOf.calls)], ['S2', 'S3'], 'only the members of the log the row names');
});

test('resolve: 一个读到日志末尾的成员持有其后的每一行，一个止于交接的成员不持有', async () => {
  assert.deepEqual(shown(await resolveOver('S2:99999')), ['S3', 99999, 'S3', 99999]);
  assert.deepEqual(shown(await resolveOver('S6:4066')), ['S6', 4066, 'S6', 4066]);
  const resolved = await resolveOver('S6:4066');
  assert.equal(rangeMeetsBlock(resolved, 5, 4060, 4066), true);    // 盖住它的块
  assert.equal(rangeMeetsBlock(resolved, 5, 4064, 4066), true);    // 只盖住它之前最后一行之后的行：行本身在区间内
  assert.equal(rangeMeetsBlock(resolved, 5, 4060, 4065), false);
  const stopped = { ...INTERVALS, S6: { from: -Infinity, to: 4063, covers: { from: 1, to: 4063 } } };
  await assert.rejects(resolveOver('S6:4066', LINEAGE, stopped), { code: 'row_unplaced' });
});

test('resolve: 行在任何成员的区间之外抛 row_unplaced，附带标签、行号与该成员持有的段', async () => {
  const lineage = [entry('p', '/t/p.jsonl'), entry('p', '/t/p.jsonl')];
  const table = {
    S1: { from: -Infinity, to: 19, covers: { from: 10, to: 19 } },
    S2: { from: 30, to: Infinity, covers: { from: 30, to: 30 } },
  };
  assert.deepEqual(shown(await resolveOver('S1:19', lineage, table)), ['S1', 19, 'S1', 19]);
  await assert.rejects(resolveOver('S1:20', lineage, table), (error) => {
    assert.equal(error.code, 'row_unplaced');
    assert.deepEqual({ label: error.label, row: error.row, covers: error.covers },
      { label: 'S1', row: 20, covers: { from: 10, to: 19 } });
    return true;
  });
  // 另一个成员的区间是它自己的：写在 S2 的行 20 报 S2 的段
  await assert.rejects(resolveOver('S2:20', lineage, table), (error) => {
    assert.equal(error.code, 'row_unplaced');
    assert.deepEqual({ label: error.label, covers: error.covers }, { label: 'S2', covers: { from: 30, to: 30 } });
    return true;
  });
  assert.deepEqual(shown(await resolveOver('S2:35', lineage, table)), ['S2', 35, 'S2', 35]);
  await assert.rejects(resolveOver('S1:20-S1:30', lineage, table), { code: 'row_unplaced' });
  await assert.rejects(resolveOver('S1:10-S1:20', lineage, table), { code: 'row_unplaced' });   // 止端也一样
  // 一个不持有任何行实体的成员，段为 null
  const bare = [entry('q', '/t/q.jsonl'), entry('q', '/t/q.jsonl')];
  const none = { S1: { from: -Infinity, to: 9, covers: null }, S2: { from: 100, to: Infinity, covers: null } };
  await assert.rejects(resolveOver('S2:20', bare, none), (error) => {
    assert.equal(error.code, 'row_unplaced');
    assert.equal(error.covers, null);
    return true;
  });
});

test('resolve: 区间重叠的异常谱系里一行由最早的成员持有', async () => {
  const lineage = [entry('b', '/t/b.jsonl'), entry('b', '/t/b.jsonl')];
  const table = {
    S1: { from: -Infinity, to: 25, covers: { from: 10, to: 20 } },
    S2: { from: 15, to: Infinity, covers: { from: 20, to: 30 } },
  };
  assert.deepEqual(shown(await resolveOver('S2:20', lineage, table)), ['S1', 20, 'S1', 20]);
  assert.deepEqual(shown(await resolveOver('S1:30', lineage, table)), ['S2', 30, 'S2', 30]);
});

test('resolve: 标签 0 与大于成员数抛 label_out_of_range，且先于行的检查与区间的读取', async () => {
  await assert.rejects(resolveOver('S0'), (error) => {
    assert.equal(error.code, 'label_out_of_range');
    assert.deepEqual({ label: error.label, count: error.count }, { label: 'S0', count: 6 });
    return true;
  });
  await assert.rejects(resolveOver('S7:5'), { code: 'label_out_of_range' });
  await assert.rejects(resolveOver('S2-S9'), { code: 'label_out_of_range' });
  // 起端的行本会抛 row_unplaced（或读不了日志），止端的标签越界先到
  const lineage = [entry('g', '/t/g.jsonl')];
  const gap = { S1: { from: -Infinity, to: 19, covers: { from: 10, to: 19 } } };
  await assert.rejects(resolveOver('S1:20-S9:1', lineage, gap), { code: 'label_out_of_range' });
  const intervalOf = intervalsFrom({});
  await assert.rejects(resolveHistoryRange(parseHistoryRange('S2:880-S0:1'), labelHistorySources(LINEAGE), intervalOf),
    { code: 'label_out_of_range' });
  assert.deepEqual(intervalOf.calls, []);
  await assert.rejects(resolveHistoryRange(parseHistoryRange('S1:1'), [], intervalsFrom(INTERVALS)), { code: 'label_out_of_range' });
});

test('resolve: Source 读不了时原样抛出读取失败 —— 不是两种范围报错之一，裸标签不受影响', async () => {
  const boom = new Error('the log could not be read');
  const sources = labelHistorySources(LINEAGE);
  const failing = (settle) => {
    const intervalOf = (member) => { intervalOf.calls.push(member.label); return settle(); };
    intervalOf.calls = [];
    return intervalOf;
  };
  const rejected = failing(() => Promise.reject(boom));
  await assert.rejects(resolveHistoryRange(parseHistoryRange('S2:880'), sources, rejected), (error) => error === boom);
  const thrown = failing(() => { throw boom; });
  await assert.rejects(resolveHistoryRange(parseHistoryRange('S2:880-S6'), sources, thrown), (error) => error === boom);
  await assert.rejects(resolveHistoryRange(parseHistoryRange('S2-S6:4063'), sources, thrown), (error) => error === boom);
  // 裸标签：Source 读不了也解析得出，且没有去读
  for (const text of ['S2', 'S2-S6', 'S3']) {
    const intervalOf = failing(() => { throw boom; });
    const resolved = await resolveHistoryRange(parseHistoryRange(text), sources, intervalOf);
    assert.equal(isRowRange(resolved), false, text);
    assert.deepEqual(intervalOf.calls, [], text);
  }
});

test('resolve: 两个报错码之外没有第三种地址报错 —— 颠倒的端与越界的行都照常解析', async () => {
  const allowed = new Set(['label_out_of_range', 'row_unplaced']);
  for (const text of ['S2:900-5', 'S6:10-S2:880', 'S2:0', 'S1:99999999', 'S3-S2', 'S2:5-S2', 'S9', 'S0:5-S1:1']) {
    try {
      await resolveOver(text);
    } catch (error) {
      assert.ok(allowed.has(error.code), `${text}: ${error.code ?? error.message}`);
    }
  }
  await assert.doesNotReject(resolveOver('S2:900-5'));
  await assert.doesNotReject(resolveOver('S6:10-S2:880'));
});

test('isRowRange: 单独一行、同成员简写、跨成员两个行地址为真；裸标签与混用为假', async () => {
  for (const text of ['S2:880', 'S2:880-900', 'S2:880-S2:900', 'S2:880-S6:4063']) {
    assert.equal(isRowRange(await resolveOver(text)), true, text);
  }
  for (const text of ['S2', 'S2-S6', 'S2:880-S6', 'S2-S6:4063']) {
    assert.equal(isRowRange(await resolveOver(text)), false, text);
  }
});

test('rangeMeetsBlock / rangeHoldsRow: 按（成员序，行号）的字典序，闭区间，跨成员取中间成员的整段', async () => {
  const resolved = await resolveOver('S2:880-S6:4063');   // (S2, 880) … (S6, 4063)
  // 起端成员：880 起
  assert.equal(rangeMeetsBlock(resolved, 1, 100, 879), false);
  assert.equal(rangeMeetsBlock(resolved, 1, 100, 880), true);    // 止于起端：闭区间
  assert.equal(rangeMeetsBlock(resolved, 1, 870, 890), true);
  assert.equal(rangeMeetsBlock(resolved, 1, 4000, 5000), true);
  // 中间的成员：整个成员都在，不论行号
  for (const index of [2, 3, 4]) assert.equal(rangeMeetsBlock(resolved, index, 1, 1), true, `member ${index}`);
  // 止端成员：到 4063 止
  assert.equal(rangeMeetsBlock(resolved, 5, 1, 10), true);
  assert.equal(rangeMeetsBlock(resolved, 5, 4063, 4100), true);   // 始于止端：闭区间
  assert.equal(rangeMeetsBlock(resolved, 5, 4064, 4100), false);
  // 两端之外的成员
  assert.equal(rangeMeetsBlock(resolved, 0, 1, 99999), false);
  assert.equal(rangeMeetsBlock(resolved, 6, 1, 99999), false);
  // 一行的包含
  assert.equal(rangeHoldsRow(resolved, 1, 880), true);
  assert.equal(rangeHoldsRow(resolved, 1, 879), false);
  assert.equal(rangeHoldsRow(resolved, 3, 1), true);
  assert.equal(rangeHoldsRow(resolved, 5, 4063), true);
  assert.equal(rangeHoldsRow(resolved, 5, 4064), false);
  assert.equal(rangeHoldsRow(resolved, 0, 10), false);
});

test('rangeMeetsBlock / rangeHoldsRow: 同成员的行区间与混用的范围', async () => {
  const within = await resolveOver('S2:5-880');
  assert.equal(rangeMeetsBlock(within, 1, 881, 900), false);
  assert.equal(rangeMeetsBlock(within, 1, 880, 900), true);
  assert.equal(rangeMeetsBlock(within, 1, 1, 4), false);
  assert.equal(rangeMeetsBlock(within, 1, 1, 5), true);
  assert.equal(rangeMeetsBlock(within, 1, 6, 7), true);          // 范围盖住块
  assert.equal(rangeMeetsBlock(within, 1, 1, 4063), true);       // 块盖住范围
  assert.equal(rangeMeetsBlock(within, 2, 1, 4063), false);
  const mixed = await resolveOver('S2:880-S6');   // 止端是 S6 的整段
  assert.equal(rangeMeetsBlock(mixed, 5, 4000, 4063), true);
  assert.equal(rangeMeetsBlock(mixed, 5, 1, 1), true);
  assert.equal(rangeMeetsBlock(mixed, 6, 1, 1), false);
  assert.equal(rangeMeetsBlock(mixed, 1, 1, 879), false);
  const open = await resolveOver('S2-S2:880');      // 起端是 S2 的段起点
  assert.equal(rangeMeetsBlock(open, 1, 1, 1), true);
  assert.equal(rangeMeetsBlock(open, 1, 881, 900), false);
});

test('颠倒的端不设规则：解析不抛错，范围交集为空 —— 一个同时跨过两个颠倒端点的块也不相交', async () => {
  const sameMember = await resolveOver('S2:880-5');             // 起端在止端之后
  assert.deepEqual(shown(sameMember), ['S2', 880, 'S2', 5]);
  assert.equal(rangeMeetsBlock(sameMember, 1, 1, 4063), false);   // 块盖住 5 与 880 两个端点
  assert.equal(rangeMeetsBlock(sameMember, 1, 5, 5), false);
  assert.equal(rangeMeetsBlock(sameMember, 1, 880, 880), false);
  assert.equal(rangeHoldsRow(sameMember, 1, 5), false);
  assert.equal(rangeHoldsRow(sameMember, 1, 880), false);
  assert.equal(rangeHoldsRow(sameMember, 1, 100), false);
  const acrossMembers = await resolveOver('S6:4063-S2:880');
  assert.equal(rangeMeetsBlock(acrossMembers, 1, 1, 4063), false);
  assert.equal(rangeMeetsBlock(acrossMembers, 3, 1, 1), false);
  assert.equal(rangeMeetsBlock(acrossMembers, 5, 1, 4063), false);
  const bare = await resolveOver('S6-S2');
  for (let index = 0; index < 6; index += 1) assert.equal(rangeMeetsBlock(bare, index, 1, 99999), false, `member ${index}`);
});

test('resolve: 解析后的范围可原样写出再读回', async () => {
  for (const text of ['S2:880-S6:4063', 'S2:1200', 'S2:880-900', 'S2', 'S2-S6', 'S2:880-S6']) {
    const resolved = await resolveOver(text);
    const written = formatResolvedRange(resolved);
    assert.deepEqual(parseHistoryRange(written), { from: { label: resolved.from.label, row: resolved.from.row },
      to: { label: resolved.to.label, row: resolved.to.row } }, text);
  }
});

test('atMost orders positions by member and then row, a bare end reaching past every row of its member', () => {
  assert.equal(atMost({ index: 0, row: 9 }, { index: 1, row: 1 }), true);
  assert.equal(atMost({ index: 1, row: 1 }, { index: 0, row: 9 }), false);
  assert.equal(atMost({ index: 1, row: 4 }, { index: 1, row: 4 }), true);
  assert.equal(atMost({ index: 1, row: 5 }, { index: 1, row: 4 }), false);
  assert.equal(atMost({ index: 1, row: 5 }, { index: 1, row: Infinity }), true);
  assert.equal(atMost({ index: 1, row: -Infinity }, { index: 1, row: 0 }), true);
});
