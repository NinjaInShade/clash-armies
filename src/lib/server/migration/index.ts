import type { MigrationFn } from './migrator';
import v0_0_1 from './v0_0_1';
import v0_0_2 from './v0_0_2';
import v0_1_0 from './v0_1_0';
import v0_1_1 from './v0_1_1';
import v0_2_0 from './v0_2_0';
import v0_3_0 from './v0_3_0';
import v0_4_0 from './v0_4_0';
import v0_5_0 from './v0_5_0';
import v0_8_0 from './v0_8_0';
import v0_9_0 from './v0_9_0';
import v0_10_0 from './v0_10_0';
import v0_13_0 from './v0_13_0';
import v0_14_0 from './v0_14_0';

export function migration(runStep: MigrationFn) {
	v0_0_1(runStep);
	v0_0_2(runStep);
	v0_1_0(runStep);
	v0_1_1(runStep);
	v0_2_0(runStep);
	v0_3_0(runStep);
	v0_4_0(runStep);
	v0_5_0(runStep);
	v0_8_0(runStep);
	v0_9_0(runStep);
	v0_10_0(runStep);
	v0_13_0(runStep);
	v0_14_0(runStep);
}
