'use strict'

exports.setup = function() {}

exports.up = function(db) {
	return db
		.createTable('lti13_records', {
			id: {
				type: 'UUID',
				primaryKey: true,
				defaultValue: new String('uuid_generate_v4()')
			},
			record_type: { type: 'varchar', length: 32, notNull: true },
			record_key: { type: 'text', notNull: true },
			data: { type: 'jsonb', notNull: true },
			created_at: {
				type: 'timestamp WITH TIME ZONE',
				notNull: true,
				defaultValue: new String('now()')
			}
		})
		.then(() =>
			db.addIndex(
				'lti13_records',
				'lti13_records_type_key_unique',
				['record_type', 'record_key'],
				true
			)
		)
		.then(() =>
			db.addIndex('lti13_records', 'lti13_records_id_token_expiry', ['record_type', 'created_at'])
		)
}

exports.down = function(db) {
	return db.dropTable('lti13_records')
}

exports._meta = {
	version: 1
}
