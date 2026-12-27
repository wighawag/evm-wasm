/** What the tests of a session look with. */
import type {Session, Variable} from '../../src/session.js';
import {open, type Ran} from '../rig.js';
import type {Build} from './contracts.js';

export const shown = (variables: Variable[] | undefined) =>
	Object.fromEntries(
		(variables ?? []).map((one) => [
			one.name,
			'value' in one
				? one.value
				: 'length' in one
					? {length: one.length}
					: 'isMapping' in one
						? 'a mapping'
						: {unknown: one.unknown},
		]),
	);

/** The first step on a line. */
export async function stepOn(session: Session, line: number, from = 0) {
	for (
		let step: number | undefined = from;
		step !== undefined;
		step = session.move(step, 'into')
	)
		if ((await session.at(step)).place?.line === line) return step;
	throw new Error(`line ${line} did not run`);
}

/** Opens what ran, and gives its session back at the end. */
export async function using<T>(
	ran: Ran,
	{sources}: Pick<Build, 'sources'>,
	look: (session: Session) => Promise<T>,
) {
	const session = await open(ran, sources);
	try {
		return await look(session);
	} finally {
		session.close();
	}
}
