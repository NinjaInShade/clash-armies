import { sql } from 'kysely';
import z from 'zod';
import type { Database } from '#server/db.ts';
import { logger } from '#server/logger.ts';

export type SettingName = 'clashAPI' | 'battleCollector' | 'liveMeta' | 'metricWeights' | 'announcement';

export type SavedSetting = {
	/**
	 * As saved.
	 *
	 * Should be validated before use, e.g. with {@link parseOverrides}.
	 */
	value: unknown;
	updatedTime: Date;
	/** Who last saved it (null if their account is gone) */
	updatedBy: string | null;
};

/** A schema per config field */
export type FieldSchemas<T> = { [K in keyof T]: z.ZodType<T[K]> };

const log = logger('clash-armies:settings');

/**
 * App settings, typically changed from the admin panel.
 */
export class SettingsStore {
	private db: Database;

	constructor(db: Database) {
		this.db = db;
	}

	/**
	 * A setting as saved (null if it never has been).
	 */
	public async get(name: SettingName): Promise<SavedSetting | null> {
		const row = await this.db
			.selectFrom('settings as s')
			.leftJoin('users as u', 'u.id', 's.updatedBy')
			.where('s.name', '=', name)
			.select(['s.value', 's.updatedTime', 'u.username'])
			.executeTakeFirst();
		if (!row) {
			return null;
		}
		return { value: row.value, updatedTime: row.updatedTime, updatedBy: row.username };
	}

	/**
	 * Saves a setting.
	 *
	 * Records who saved it and when.
	 */
	public async set(name: SettingName, value: unknown, userId: number) {
		const json = JSON.stringify(value);
		await this.db
			.insertInto('settings')
			.values({ name, value: json, updatedBy: userId })
			.onDuplicateKeyUpdate({ value: json, updatedBy: userId, updatedTime: sql`NOW()` })
			.execute();
	}
}

/**
 * The values from `config` that differ from their `defaults`.
 *
 * Recommended when updating a setting, so only differences are saved to
 * the DB, meaning if the defaults later change, the values are correct.
 */
export function overridesOf<T extends object>(config: T, defaults: T): Partial<T> {
	const differences = Object.entries(config).filter(([key, value]) => {
		return !isEqual(value, defaults[key as keyof T]);
	});
	return Object.fromEntries(differences) as Partial<T>;
}

/**
 * The saved overrides that are still valid.
 *
 * Invalid ones (e.g. after a limit changed in code) are skipped with a warning, rather than failing startup.
 *
 * @param label what they're overrides of, for the warnings (e.g. "live meta config")
 */
export function parseOverrides<T extends object>(saved: unknown, schemas: FieldSchemas<T>, label: string): Partial<T> {
	if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
		if (saved !== undefined) {
			log.warn(`Ignoring saved ${label}, as it isn't an object`);
		}
		return {};
	}

	const overrides: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(saved)) {
		const schema = schemas[key as keyof T];
		const result = schema?.safeParse(value);
		if (!result?.success) {
			log.warn(`Ignoring saved ${label} "${key}", as it is no longer valid`);
			continue;
		}
		overrides[key] = result.data;
	}

	return overrides as Partial<T>;
}

/**
 * A schema for a whole config, where any field can keep its default.
 *
 * So a default outside the limits doesn't stop the other fields being saved.
 */
export function configSchema<T extends object>(schemas: FieldSchemas<T>, defaults: T) {
	const fieldsEntries = Object.entries<z.ZodType>(schemas).map(([key, schema]) => {
		const fallback = defaults[key as keyof T];
		return [
			key,
			z.unknown().transform((value, ctx) => {
				if (isEqual(value, fallback)) {
					return value;
				}
				return parseInto(schema, value, ctx);
			}),
		];
	});
	const fields = Object.fromEntries(fieldsEntries);
	return z.object(fields).strict() as unknown as z.ZodType<T>;
}

/**
 * Parses `value` with `schema`, adding any issues to `ctx`.
 */
function parseInto(schema: z.ZodType, value: unknown, ctx: z.RefinementCtx) {
	const result = schema.safeParse(value);
	if (result.success) {
		return result.data;
	}
	for (const issue of result.error.issues) {
		ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
	}
	return z.NEVER;
}

function isEqual(a: unknown, b: unknown) {
	return JSON.stringify(a) === JSON.stringify(b);
}
