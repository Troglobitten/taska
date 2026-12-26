/** Fills an empty Taska with made-up tasks, for trying it out, for the tests and for the pictures in the README. */
import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from '../server/clock.ts';
import { newId, Store } from '../server/store.ts';

type Sample = [name: string, group: string, every: number, unit: string, done: number[], more?: { notes?: string; paused?: number; own?: [number, string] }];

const SAMPLES: Sample[] = [
  ['Change bed sheets', 'Bedroom', 4, 'w', [34, 63, 92], { notes: 'Spare set is in the hall cupboard.\nWash at 60 degrees.' }],
  ['Water the plants', 'Living room', 1, 'w', [8, 15, 22]],
  ['Descale the kettle', 'Kitchen', 2, 'm', [59, 121], { notes: 'Half vinegar, half water. Boil, wait 20 minutes, rinse twice.' }],
  ['Wipe the counters', 'Kitchen', 2, 'd', [1, 3, 5]],
  ['Vacuum downstairs', 'Living room', 1, 'w', [3, 11, 18]],
  ['Clean the shower drain', 'Bathroom', 1, 'm', [23, 55]],
  ['Check tyre pressure', 'Car', 6, 'w', [30, 74], { notes: '2.4 front, 2.2 rear.' }],
  ['Wash the car', 'Car', 2, 'm', [47, 110]],
  ['Clean the oven', 'Kitchen', 3, 'm', [41, 139]],
  ['Test smoke alarms', 'Whole house', 6, 'm', [120]],
  ['Boiler service', 'Whole house', 1, 'y', [210, 580], { own: [7, '18:30'] }],
  ['Clean the gutters', 'Garden', 1, 'y', [300]],
  ['Mow the lawn', 'Garden', 2, 'w', [66, 80], { paused: 60 }],
];

export function addSamples(db: DatabaseSync, clock: Clock): void {
  const store = new Store(db, clock);
  const today = store.today();
  for (const [name, group, every, unit, done, { notes = '', paused, own } = {}] of SAMPLES) {
    const id = newId();
    store.change(() => store.addTask({ id, name, every, unit, left: 0, newGroup: group }));
    for (const ago of done) store.change(() => store.complete(id, { id: newId(), ago }));
    if (notes || own) {
      const task = store.tasks().find((entry) => entry.id === id)!;
      store.change(() => store.editTask(id, { ...task, notes, ...(own && { message: 'own', messageBefore: own[0], messageTime: own[1] }) }));
    }
    if (paused) {
      store.change(() => store.pause(id));
      db.prepare('UPDATE pauses SET from_day = ? WHERE task_id = ?').run(today - paused, id);
    }
  }
}
