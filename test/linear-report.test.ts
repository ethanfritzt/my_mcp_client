import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLinearTaskReport, parseLinearReportView } from '../src/linear-report.js';

test('Linear report keeps UAT actionable even with a completed status type', () => {
  const report = buildLinearTaskReport({
    structuredContent: {
      issues: [
        { identifier: 'LIN-1', title: 'UAT task', status: { name: 'UAT', type: 'completed' } },
        { identifier: 'LIN-2', title: 'Done task', status: { name: 'Done', type: 'completed' } },
        { identifier: 'LIN-3', title: 'Canceled task', status: { name: 'Canceled' } },
        { identifier: 'LIN-4', title: 'Duplicate task', status: { name: 'Duplicate' } }
      ]
    }
  }, 'all');

  assert.equal(report.counts.actionable, 1);
  assert.equal(report.counts.nonActionable, 3);
  assert.deepEqual(report.counts.byStatus.UAT, { total: 1, actionable: 1, nonActionable: 0 });
  assert.equal(report.tasks.find((task) => task.identifier === 'LIN-1')?.actionable, true);
});

test('active reports exclude archived tasks while all reports retain them', () => {
  const result = {
    issues: [
      { identifier: 'LIN-1', status: { name: 'UAT', type: 'completed' }, archived: false },
      { identifier: 'LIN-2', status: { name: 'Done', type: 'completed' }, archived: true }
    ]
  };

  const active = buildLinearTaskReport(result);
  const all = buildLinearTaskReport(result, 'all');

  assert.equal(active.counts.total, 1);
  assert.equal(active.archived.count, 1);
  assert.deepEqual(active.tasks.map((task) => task.identifier), ['LIN-1']);
  assert.equal(all.counts.total, 2);
  assert.deepEqual(all.tasks.map((task) => task.identifier), ['LIN-1', 'LIN-2']);
});

test('archive metadata is optional and unknown archives remain in active view', () => {
  const report = buildLinearTaskReport({ issues: [{ identifier: 'LIN-1', status: 'UAT' }] });

  assert.equal(report.counts.total, 1);
  assert.equal(report.archived.known, false);
  assert.equal(report.archived.unknown, 1);
  assert.equal(report.counts.byStatus.UAT.actionable, 1);
});

test('report view accepts only active or all', () => {
  assert.equal(parseLinearReportView(undefined), 'active');
  assert.equal(parseLinearReportView('all'), 'all');
  assert.throws(() => parseLinearReportView('archived'), /--view must be either/);
});
