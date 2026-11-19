import { sql } from 'kysely';
import type { Database } from '#server/db.ts';

type DatabaseTable = {
	name: string;
	rowCount: number;
	/** Size of the table's data, in bytes, before compression (disk size is unreadable without PROCESS privilege) */
	dataBytes: number;
	/** Size of the table's indexes, in bytes */
	indexBytes: number;
};

/** InnoDB buffer pool size */
type DatabaseBufferPool = {
	/** Size of the buffer pool, in bytes */
	sizeBytes: number;
	/** Number of logical reads that InnoDB could not satisfy from the buffer pool, and had to read directly from disk */
	reads: number;
	/** Number of logical read requests */
	readRequests: number;
};

export type DatabaseStats = {
	tables: DatabaseTable[];
	bufferPool: DatabaseBufferPool;
};

export async function getDatabaseStats(db: Database): Promise<DatabaseStats> {
	const [tables, status, poolSize] = await Promise.all([
		sql<{ name: string; rowCount: number; dataBytes: number; indexBytes: number }>`
			SELECT
			    TABLE_NAME AS name,
				TABLE_ROWS AS rowCount,
				DATA_LENGTH AS dataBytes,
				INDEX_LENGTH AS indexBytes
			FROM information_schema.TABLES
			WHERE TABLE_SCHEMA = DATABASE()
			    AND TABLE_TYPE = 'BASE TABLE'
		`.execute(db),
		sql<{
			Variable_name: string;
			Value: string;
		}>`
		    SHOW GLOBAL STATUS
			WHERE Variable_name IN ('Innodb_buffer_pool_reads', 'Innodb_buffer_pool_read_requests')
		`.execute(db),
		sql<{ size: number }>`SELECT @@innodb_buffer_pool_size AS size`.execute(db),
	]);

	const statusValue = (name: string) => {
		const found = status.rows.find((row) => row.Variable_name === name)?.Value ?? 0;
		return Number(found);
	};

	return {
		tables: tables.rows.map((row) => ({
			name: row.name,
			rowCount: Number(row.rowCount),
			dataBytes: Number(row.dataBytes),
			indexBytes: Number(row.indexBytes),
		})),
		bufferPool: {
			sizeBytes: Number(poolSize.rows[0]?.size ?? 0),
			reads: statusValue('Innodb_buffer_pool_reads'),
			readRequests: statusValue('Innodb_buffer_pool_read_requests'),
		},
	};
}
