import lti from '../server/lti'

let mockLti13Provider
jest.mock('../server/lti1p3_provider', () => ({
	getProvider: () => mockLti13Provider
}))
jest.mock('../server/db')
jest.mock('uuid')
jest.mock('../server/logger')
jest.mock('../server/insert_event')

const moment = require('moment')
const db = oboRequire('server/db')
const logger = oboRequire('server/logger')
const insertEvent = oboRequire('server/insert_event')

const logId = 'DEADBEEF-0000-DEAD-BEEF-1234DEADBEEF'
let _DateToISOString

jest.mock('../server/config', () => {
	return {
		lti: {
			keys: {
				testkey: 'testsecret'
			}
		}
	}
})

jest.mock('ims-lti/src/extensions/outcomes', () => {
	const OutcomeService = function() {
		this.service_url = 'lis_outcome_service_url'
	}
	OutcomeService.__setNextSendReplaceResultReturn = function(rtnValue) {
		OutcomeService.__send_replace_result_value = rtnValue
	}
	OutcomeService.__setNextSendReplaceResultError = function(e) {
		OutcomeService.__send_replace_result_error = e
	}
	OutcomeService.prototype.send_replace_result = function(score, cb) {
		if (OutcomeService.__send_replace_result_error) {
			cb(OutcomeService.__send_replace_result_error, null)
			delete OutcomeService.__send_replace_result_error
		} else {
			cb(null, OutcomeService.__send_replace_result_value)
			delete OutcomeService.__send_replace_result_value
		}
	}

	return {
		OutcomeService
	}
})
const OutcomeService = require('ims-lti/src/extensions/outcomes').OutcomeService

const mockDate = () => {
	global.Date.prototype.toISOString = () => 'MOCKED-ISO-DATE-STRING'
}

class MockedBadReqVars {
	get lis_outcome_service_url() {
		throw new Error('Some Unexpected Error')
	}

	get lis_result_sourcedid() {
		return 'lis_result_sourcedid'
	}
}

// Set assessmentScore to null to specify no assessment score record
const mockSendAssessScoreDBCalls = (
	assessmentScore, // Use 'missing' to indicate no assessment score record
	ltiPrevRecordScoreSent,
	creationDate,
	sendReplaceResultSuccessful,
	ltiHasOutcome, // Use 'missing' to indicate no launch, 'error' to throw an error
	ltiKey = 'testkey',
	insertLTIAssessmentScoreSucceeds = true,
	previewMode = false
) => {
	if (assessmentScore === 'missing') {
		// mock getLatestHighestAssessmentScoreRecord
		const noDataError = new db.errors.QueryResultError(db.errors.queryResultErrorCode.noData)
		db.one.mockRejectedValueOnce(noDataError)
	} else {
		// mock getLatestHighestAssessmentScoreRecord
		db.one.mockResolvedValueOnce({
			id: 'assessment-score-id',
			userId: 'user-id',
			draftId: 'draft-id',
			contentId: 'content-id',
			assessmentId: 'assessment-id',
			attemptId: 'attempt-id',
			score: assessmentScore,
			scoreDetails: {
				status: 'passed',
				rewardTotal: 0,
				attemptScore: assessmentScore,
				rewardedMods: [],
				attemptNumber: 1,
				assessmentScore: assessmentScore,
				assessmentModdedScore: assessmentScore
			},
			isPreview: previewMode === true
		})

		// mock getLatestSuccessfulLTIAssessmentScoreRecord
		if (ltiPrevRecordScoreSent === null) {
			db.oneOrNone.mockResolvedValueOnce(null)
		} else {
			db.oneOrNone.mockResolvedValueOnce({
				id: 'lti-assessment-score-id',
				created_at: creationDate,
				assessment_score_id: 'assessment-score-id',
				launch_id: 'launch-id',
				score_sent: ltiPrevRecordScoreSent,
				status_details: null,
				log_id: logId,
				status: 'success',
				gradebook_status: 'ok_gradebook_matches_assessment_score',
				is_preview: false
			})
		}

		// mock retrieveLtiLaunch:
		if (ltiHasOutcome === 'missing') {
			db.oneOrNone.mockResolvedValueOnce(false)
		} else if (ltiHasOutcome === 'error') {
			db.oneOrNone.mockResolvedValueOnce({
				id: 'launch-id',
				data: new MockedBadReqVars(),
				lti_key: ltiKey,
				created_at: creationDate
			})
		} else {
			db.oneOrNone.mockResolvedValueOnce({
				id: 'launch-id',
				data: {
					lis_outcome_service_url: ltiHasOutcome ? 'lis_outcome_service_url' : null,
					lis_result_sourcedid: 'lis_result_sourcedid'
				},
				lti_key: ltiKey,
				created_at: creationDate
			})
		}
	}

	// mock insertLTIAssessmentScore:
	if (insertLTIAssessmentScoreSucceeds) {
		db.one.mockResolvedValueOnce({ id: 'new-lti-assessment-score-id' })
	} else {
		const noDataError = new db.errors.QueryResultError(db.errors.queryResultErrorCode.noData)
		db.one.mockRejectedValueOnce(noDataError)
	}

	// mock insertEvent
	db.one.mockResolvedValueOnce(true)

	OutcomeService.__setNextSendReplaceResultReturn(sendReplaceResultSuccessful)
}

describe('lti', () => {
	beforeAll(() => {
		jest.mock('ims-lti/src/extensions/outcomes')
	})

	afterAll(() => {})

	beforeEach(() => {
		jest.resetAllMocks()
		_DateToISOString = global.Date.prototype.toISOString
	})

	afterEach(() => {
		global.Date.prototype.toISOString = _DateToISOString
	})

	test('findSecretForKey should find the appropriate secret for a given key', () => {
		const secret = lti.findSecretForKey('testkey')
		expect(secret).toBe('testsecret')
	})

	test('findSecretForKey should fail to find an unused key', () => {
		expect(lti.findSecretForKey('fakekey')).toBe(null)
	})

	test.each([
		[0, true],
		[0.1, true],
		[0.9, true],
		[1, true],
		[-1, false],
		[1.1, false],
		[null, false],
		[undefined, false], //eslint-disable-line no-undefined
		[true, false],
		[false, false],
		[NaN, false],
		['0', false],
		['1', false],
		['0.5', false],
		[Infinity, false],
		[-Infinity, false]
	])('isScoreValid(%s) returns %s', (score, expected) => {
		expect(lti.isScoreValid(score)).toBe(expected)
	})

	test('isLaunchExpired checks if a launch is expired after 5 hours', () => {
		const isLaunchExpired = lti.isLaunchExpired

		expect(isLaunchExpired(moment().toISOString())).toBe(false)
		expect(
			isLaunchExpired(
				moment()
					.subtract(1, 'minute')
					.toISOString()
			)
		).toBe(false)
		expect(
			isLaunchExpired(
				moment()
					.subtract(295, 'minute')
					.toISOString()
			)
		).toBe(false)
		expect(
			isLaunchExpired(
				moment()
					.subtract(301, 'minute')
					.toISOString()
			)
		).toBe(true)
	})

	const unsent = 'error_newer_assessment_score_unsent'
	const unk = 'error_state_unknown'
	const invalid = 'error_invalid'
	const okNull = 'ok_null_score_not_sent'
	const match = 'ok_gradebook_matches_assessment_score'
	const noOutcome = 'ok_no_outcome_service'
	const okPreview = 'ok_preview_mode'

	test.each([
		['unknownOutcome', 'nullScore', false, false, okNull],
		['unknownOutcome', 'invalidScore', false, false, unk],
		['unknownOutcome', 'sameScore', false, false, match],
		['unknownOutcome', 'differentScore', false, false, unk],
		['unknownOutcome', 'nullScore', true, false, invalid],
		['unknownOutcome', 'invalidScore', true, false, invalid],
		['unknownOutcome', 'sameScore', true, false, invalid],
		['unknownOutcome', 'differentScore', true, false, invalid],
		['noOutcome', 'nullScore', false, false, noOutcome],
		['noOutcome', 'invalidScore', false, false, noOutcome],
		['noOutcome', 'sameScore', false, false, noOutcome],
		['noOutcome', 'differentScore', false, false, noOutcome],
		['noOutcome', 'nullScore', true, false, invalid],
		['noOutcome', 'invalidScore', true, false, invalid],
		['noOutcome', 'sameScore', true, false, invalid],
		['noOutcome', 'differentScore', true, false, invalid],
		['hasOutcome', 'nullScore', false, false, okNull],
		['hasOutcome', 'invalidScore', false, false, unk],
		['hasOutcome', 'sameScore', false, false, match],
		['hasOutcome', 'differentScore', false, false, unsent],
		['hasOutcome', 'nullScore', true, false, invalid],
		['hasOutcome', 'invalidScore', true, false, invalid],
		['hasOutcome', 'sameScore', true, false, match],
		['hasOutcome', 'differentScore', true, false, match],
		['unknownOutcome', 'nullScore', false, true, okPreview],
		['unknownOutcome', 'invalidScore', false, true, okPreview],
		['unknownOutcome', 'sameScore', false, true, okPreview],
		['unknownOutcome', 'differentScore', false, true, okPreview],
		['unknownOutcome', 'nullScore', true, true, okPreview],
		['unknownOutcome', 'invalidScore', true, true, okPreview],
		['unknownOutcome', 'sameScore', true, true, okPreview],
		['unknownOutcome', 'differentScore', true, true, okPreview],
		['noOutcome', 'nullScore', false, true, okPreview],
		['noOutcome', 'invalidScore', false, true, okPreview],
		['noOutcome', 'sameScore', false, true, okPreview],
		['noOutcome', 'differentScore', false, true, okPreview],
		['noOutcome', 'nullScore', true, true, okPreview],
		['noOutcome', 'invalidScore', true, true, okPreview],
		['noOutcome', 'sameScore', true, true, okPreview],
		['noOutcome', 'differentScore', true, true, okPreview],
		['hasOutcome', 'nullScore', false, true, okPreview],
		['hasOutcome', 'invalidScore', false, true, okPreview],
		['hasOutcome', 'sameScore', false, true, okPreview],
		['hasOutcome', 'differentScore', false, true, okPreview],
		['hasOutcome', 'nullScore', true, true, okPreview],
		['hasOutcome', 'invalidScore', true, true, okPreview],
		['hasOutcome', 'sameScore', true, true, okPreview],
		['hasOutcome', 'differentScore', true, true, okPreview]
	])(
		'getGradebookStatus(%s, %s, %s, %s) returns %s',
		(outcomeType, scoreType, replaceResultWasSentSuccessfully, isPreview, expected) => {
			expect(
				lti.getGradebookStatus(outcomeType, scoreType, replaceResultWasSentSuccessfully, isPreview)
			).toBe(expected)
		}
	)

	test('getLatestHighestAssessmentScoreRecord returns an object with expected properties', () => {
		const getLatestHighestAssessmentScoreRecord = lti.getLatestHighestAssessmentScoreRecord

		const mockQueryResults = {
			id: 'id',
			user_id: 'user_id',
			draft_id: 'draft_id',
			draft_content_id: 'content_id',
			assessment_id: 'assessment_id',
			attempt_id: 'attempt_id',
			score: 'score',
			is_preview: 'preview',
			score_details: 'details'
		}

		db.one.mockResolvedValueOnce(mockQueryResults)

		return getLatestHighestAssessmentScoreRecord(
			'user_id',
			'draft_id',
			'assessment_id',
			false
		).then(result => {
			expect(result).toEqual(mockQueryResults)
		})
	})

	test('getLatestHighestAssessmentScoreRecord returns error if nothing returned', () => {
		expect.hasAssertions()
		const getLatestHighestAssessmentScoreRecord = lti.getLatestHighestAssessmentScoreRecord
		const noDataError = new db.errors.QueryResultError(db.errors.queryResultErrorCode.noData)

		// simulate pg-promies.one throwing no results error
		db.one.mockRejectedValueOnce(noDataError)

		return expect(
			getLatestHighestAssessmentScoreRecord('user_id', 'draft_id', 'assessment_id', false)
		).rejects.toThrow('No assessment score found')
	})

	test('getLatestHighestAssessmentScoreRecord returns error toomany rows returned', () => {
		expect.hasAssertions()
		const getLatestHighestAssessmentScoreRecord = lti.getLatestHighestAssessmentScoreRecord
		const multipleResultError = new db.errors.QueryResultError(
			db.errors.queryResultErrorCode.multiple
		)

		// simulate pg-promies.one throwing multiple results error
		db.one.mockRejectedValueOnce(multipleResultError)

		return expect(
			getLatestHighestAssessmentScoreRecord('user_id', 'draft_id', 'assessment_id', false)
		).rejects.toBe(multipleResultError) // cant use expect().throws, so match the expected mock error
	})

	test('getLatestHighestAssessmentScoreRecord returns error if an error occurs', () => {
		expect.hasAssertions()
		const getLatestHighestAssessmentScoreRecord = lti.getLatestHighestAssessmentScoreRecord
		const otherError = new Error('some other error')

		// simulate some other error
		db.one.mockRejectedValueOnce(otherError)

		return expect(
			getLatestHighestAssessmentScoreRecord('user_id', 'draft_id', 'assessment_id', false)
		).rejects.toBe(otherError)
	})

	test('getLatestSuccessfulLTIAssessmentScoreRecord returns a record with expected values', () => {
		db.oneOrNone.mockResolvedValueOnce({ properties: 'properties' })

		return lti.getLatestSuccessfulLTIAssessmentScoreRecord(123).then(result => {
			expect(result).toEqual({
				properties: 'properties'
			})
		})
	})

	test('send same assessment score results in "success" and "ok_gradebook_matches_assessment"', () => {
		mockSendAssessScoreDBCalls(100, 1, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI attempting replaceResult of score:"1" for assessmentScoreId:"assessment-score-id" for user:"user-id", draft:"draft-id", sourcedid:"lis_result_sourcedid", url:"lis_outcome_service_url" using key:"testkey"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI sendReplaceResult to "lis_outcome_service_url" with "1"'
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI replaceResult response', true, logId])
			expect(logger.info.mock.calls[6]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[7]).toEqual([
				'LTI store "success" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[8]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: 1,
						status: 'success',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: 1,
				status: 'success',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('send different assessment score results in "success" and "ok_gradebook_matches_assessment"', () => {
		mockSendAssessScoreDBCalls(100, 0.5, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI attempting replaceResult of score:"1" for assessmentScoreId:"assessment-score-id" for user:"user-id", draft:"draft-id", sourcedid:"lis_result_sourcedid", url:"lis_outcome_service_url" using key:"testkey"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI sendReplaceResult to "lis_outcome_service_url" with "1"'
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI replaceResult response', true, logId])
			expect(logger.info.mock.calls[6]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[7]).toEqual([
				'LTI store "success" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[8]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: 1,
						status: 'success',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: 1,
				status: 'success',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('send first assessment score results in "success" and "ok_gradebook_matches_assessment"', () => {
		mockSendAssessScoreDBCalls(100, null, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI attempting replaceResult of score:"1" for assessmentScoreId:"assessment-score-id" for user:"user-id", draft:"draft-id", sourcedid:"lis_result_sourcedid", url:"lis_outcome_service_url" using key:"testkey"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI sendReplaceResult to "lis_outcome_service_url" with "1"'
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI replaceResult response', true, logId])
			expect(logger.info.mock.calls[6]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[7]).toEqual([
				'LTI store "success" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[8]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: 1,
						status: 'success',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: 1,
				status: 'success',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('send null assessment score results in "not_attempted_score_is_null" and "ok_null_score_not_sent"', () => {
		mockSendAssessScoreDBCalls(null, null, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"null", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI not sending null score for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_null_score_not_sent"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_score_is_null" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_score_is_null',
						statusDetails: null,
						gradebookStatus: 'ok_null_score_not_sent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'not_attempted_score_is_null',
				statusDetails: null,
				gradebookStatus: 'ok_null_score_not_sent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('send assessment score with no outcome results in "not_attempted_no_outcome_service_for_launch" and "ok_no_outcome_service"', () => {
		mockSendAssessScoreDBCalls(null, null, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"null", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI not sending null score for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_null_score_not_sent"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_score_is_null" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_score_is_null',
						statusDetails: null,
						gradebookStatus: 'ok_null_score_not_sent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'not_attempted_score_is_null',
				statusDetails: null,
				gradebookStatus: 'ok_null_score_not_sent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('replaceResult fail for same score results in "error_replace_result_failed" and "ok_gradebook_matches_assessment_score"', () => {
		mockSendAssessScoreDBCalls(100, 1, moment().toISOString(), false, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI attempting replaceResult of score:"1" for assessmentScoreId:"assessment-score-id" for user:"user-id", draft:"draft-id", sourcedid:"lis_result_sourcedid", url:"lis_outcome_service_url" using key:"testkey"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI sendReplaceResult to "lis_outcome_service_url" with "1"'
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI replaceResult response', false, logId])
			expect(logger.error.mock.calls[0]).toEqual([
				'LTI replaceResult failed for user:"user-id" on draft:"draft-id"!',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[7]).toEqual([
				'LTI store "error_replace_result_failed" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[8]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: 1,
						status: 'error_replace_result_failed',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: 1,
				status: 'error_replace_result_failed',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('replaceResult fail for different score results in "error_replace_result_failed" and "error_newer_assessment_score_unsent"', () => {
		mockSendAssessScoreDBCalls(100, 0.5, moment().toISOString(), false, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI attempting replaceResult of score:"1" for assessmentScoreId:"assessment-score-id" for user:"user-id", draft:"draft-id", sourcedid:"lis_result_sourcedid", url:"lis_outcome_service_url" using key:"testkey"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI sendReplaceResult to "lis_outcome_service_url" with "1"'
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI replaceResult response', false, logId])
			expect(logger.error.mock.calls[0]).toEqual([
				'LTI replaceResult failed for user:"user-id" on draft:"draft-id"!',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual([
				'LTI gradebook status is "error_newer_assessment_score_unsent"',
				logId
			])
			expect(logger.info.mock.calls[7]).toEqual([
				'LTI store "error_replace_result_failed" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[8]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: 1,
						status: 'error_replace_result_failed',
						statusDetails: null,
						gradebookStatus: 'error_newer_assessment_score_unsent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: 1,
				status: 'error_replace_result_failed',
				statusDetails: null,
				gradebookStatus: 'error_newer_assessment_score_unsent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('missing key for newer assessment score results in "error_no_secret_for_key" and "error_newer_assessment_score_unsent"', () => {
		mockSendAssessScoreDBCalls(100, null, moment().toISOString(), true, true, 'nokey')
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual(['LTI ERROR: No secret found for key:"nokey"'])
			expect(logger.error.mock.calls[1]).toEqual(['LTI No secret found for key:"nokey"!', logId])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "error_newer_assessment_score_unsent"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "error_no_secret_for_key" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'nokey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'error_no_secret_for_key',
						statusDetails: null,
						gradebookStatus: 'error_newer_assessment_score_unsent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'error_no_secret_for_key',
				statusDetails: null,
				gradebookStatus: 'error_newer_assessment_score_unsent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('missing key for same assessment score results in "error_no_secret_for_key" and "ok_gradebook_matches_assessment_score"', () => {
		mockSendAssessScoreDBCalls(100, 1, moment().toISOString(), true, true, 'nokey')
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		// expect(logger.error.mock.calls).toBe(1)

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual(['LTI ERROR: No secret found for key:"nokey"'])
			expect(logger.error.mock.calls[1]).toEqual(['LTI No secret found for key:"nokey"!', logId])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "error_no_secret_for_key" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'nokey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'error_no_secret_for_key',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'error_no_secret_for_key',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('no assessment score results in "error_no_assessment_score_found" and "error_state_unknown"', () => {
		mockSendAssessScoreDBCalls('missing', 1, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: null,
					launchKey: null,
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: null
					},
					result: {
						launchId: null,
						scoreSent: null,
						status: 'error_no_assessment_score_found',
						statusDetails: null,
						gradebookStatus: 'error_state_unknown',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: null,
				scoreSent: null,
				status: 'error_no_assessment_score_found',
				statusDetails: null,
				gradebookStatus: 'error_state_unknown',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})

			// throw in some tests for the logger output
			expect(logger.info).toHaveBeenCalledWith(
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			)

			expect(logger.error).toHaveBeenCalledWith(
				'LTI no assessment score found, unable to proceed!',
				logId
			)
			expect(logger.info).toHaveBeenCalledWith(
				'LTI gradebook status is "error_state_unknown"',
				logId
			)
			expect(logger.info).toHaveBeenCalledWith(
				'LTI store "error_no_assessment_score_found" success - id:"new-lti-assessment-score-id"',
				logId
			)
			expect(logger.info).toHaveBeenCalledWith('LTI complete', logId)
		})
	})

	test('no launch for different score results in "error_no_launch_found" and "error_state_unknown"', () => {
		mockSendAssessScoreDBCalls(100, 0.5, moment().toISOString(), false, 'missing')
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual(['LTI error attempting to retrieve launch', logId])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI gradebook status is "error_state_unknown"',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI store "error_no_launch_found" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: null,
					launchKey: null,
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: null
					},
					result: {
						launchId: null,
						scoreSent: null,
						status: 'error_no_launch_found',
						statusDetails: null,
						gradebookStatus: 'error_state_unknown',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: null,
				scoreSent: null,
				status: 'error_no_launch_found',
				statusDetails: null,
				gradebookStatus: 'error_state_unknown',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})
		})
	})

	test('no launch for same score results in "error_no_launch_found" and "ok_gradebook_matches_assessment_score"', () => {
		mockSendAssessScoreDBCalls(100, 1, moment().toISOString(), false, 'missing')
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual(['LTI error attempting to retrieve launch', logId])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI store "error_no_launch_found" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: null,
					launchKey: null,
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: null
					},
					result: {
						launchId: null,
						scoreSent: null,
						status: 'error_no_launch_found',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: null,
				scoreSent: null,
				status: 'error_no_launch_found',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})
		})
	})

	test('no launch for null score results in "not_attempted_score_is_null" and "ok_null_score_not_sent"', () => {
		mockSendAssessScoreDBCalls(null, 1, moment().toISOString(), false, 'missing')
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"null", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual(['LTI error attempting to retrieve launch', logId])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI not sending null score for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "ok_null_score_not_sent"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "not_attempted_score_is_null" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: null,
					launchKey: null,
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: null
					},
					result: {
						launchId: null,
						scoreSent: null,
						status: 'not_attempted_score_is_null',
						statusDetails: null,
						gradebookStatus: 'ok_null_score_not_sent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: null,
				scoreSent: null,
				status: 'not_attempted_score_is_null',
				statusDetails: null,
				gradebookStatus: 'ok_null_score_not_sent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})
		})
	})

	test('expired launch for same score results in "error_launch_expired" and "ok_gradebook_matches_assessment_score"', () => {
		mockSendAssessScoreDBCalls(
			100,
			1,
			moment()
				.subtract(1, 'days')
				.toISOString(),
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "error_launch_expired" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'error_launch_expired',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'error_launch_expired',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('expired launch for different score results in "error_launch_expired" and "error_newer_assessment_score_unsent"', () => {
		mockSendAssessScoreDBCalls(
			100,
			0.5,
			moment()
				.subtract(1, 'days')
				.toISOString(),
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "error_newer_assessment_score_unsent"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "error_launch_expired" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'error_launch_expired',
						statusDetails: null,
						gradebookStatus: 'error_newer_assessment_score_unsent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'error_launch_expired',
				statusDetails: null,
				gradebookStatus: 'error_newer_assessment_score_unsent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('expired launch for null score results in "not_attempted_score_is_null" and "ok_null_score_not_sent"', () => {
		mockSendAssessScoreDBCalls(
			null,
			1,
			moment()
				.subtract(1, 'days')
				.toISOString(),
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"null", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI not sending null score for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_null_score_not_sent"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_score_is_null" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_score_is_null',
						statusDetails: null,
						gradebookStatus: 'ok_null_score_not_sent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'not_attempted_score_is_null',
				statusDetails: null,
				gradebookStatus: 'ok_null_score_not_sent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('expired launch for null score results in "not_attempted_score_is_null" and "ok_null_score_not_sent"', () => {
		mockSendAssessScoreDBCalls(
			null,
			1,
			moment()
				.subtract(1, 'days')
				.toISOString(),
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"null", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI not sending null score for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_null_score_not_sent"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_score_is_null" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'not_attempted_score_is_null',
				statusDetails: null,
				gradebookStatus: 'ok_null_score_not_sent',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_score_is_null',
						statusDetails: null,
						gradebookStatus: 'ok_null_score_not_sent',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})
		})
	})

	test('expired launch for no outcome launch results in "not_attempted_no_outcome_service_for_launch" and "ok_no_outcome_service"', () => {
		mockSendAssessScoreDBCalls(
			100,
			1,
			moment()
				.subtract(1, 'days')
				.toISOString(),
			true,
			false
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI No outcome service for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_no_outcome_service"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_no_outcome_service_for_launch" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_no_outcome_service_for_launch',
						statusDetails: null,
						gradebookStatus: 'ok_no_outcome_service',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'not_attempted_no_outcome_service_for_launch',
				statusDetails: null,
				gradebookStatus: 'ok_no_outcome_service',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})
		})
	})

	test('invalid score results in "error_score_is_invalid" and "error_state_unknown"', () => {
		mockSendAssessScoreDBCalls('doggo', 1, moment().toISOString(), true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"doggo", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual([
				'LTI not sending invalid score "NaN" for user:"user-id" on draft:"draft-id"!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "error_state_unknown"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "error_score_is_invalid" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'error_score_is_invalid',
						statusDetails: null,
						gradebookStatus: 'error_state_unknown',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'error_score_is_invalid',
				statusDetails: null,
				gradebookStatus: 'error_state_unknown',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('invalid score for no outcome launch results in "not_attempted_no_outcome_service_for_launch" and "ok_no_outcome_service"', () => {
		mockSendAssessScoreDBCalls('doggo', 1, moment().toISOString(), true, false)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			// expect(logger.error.mock.calls).toBe(1)
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"doggo", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI No outcome service for user:"user-id" on draft:"draft-id"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_no_outcome_service"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_no_outcome_service_for_launch" success - id:"new-lti-assessment-score-id"',
				logId
			])
			// expect(logger.error.mock.calls).toEqual(['LTI complete', logId])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_no_outcome_service_for_launch',
						statusDetails: null,
						gradebookStatus: 'ok_no_outcome_service',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'not_attempted_no_outcome_service_for_launch',
				statusDetails: null,
				gradebookStatus: 'ok_no_outcome_service',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})
		})
	})

	test('preview mode results in "not_attempted_preview_mode" and "ok_preview_mode"', () => {
		mockSendAssessScoreDBCalls(1, 1, moment().toISOString(), false, true, 'testkey', true, true)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id', true).then(() => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"1", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"true"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual(['LTI not sending preview score', logId])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_preview_mode"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_preview_mode" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_preview_mode',
						statusDetails: null,
						gradebookStatus: 'ok_preview_mode',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})
		})
	})

	test('no launch for preview mode results in "not_attempted_preview_mode" and "ok_preview_mode"', () => {
		mockSendAssessScoreDBCalls(
			1,
			1,
			moment().toISOString(),
			false,
			'missing',
			'testkey',
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id', true).then(() => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"1", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"true"',
				logId
			])
			expect(logger.error.mock.calls[0]).toEqual(['LTI error attempting to retrieve launch', logId])
			expect(logger.info.mock.calls[2]).toEqual(['LTI not sending preview score', logId])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "ok_preview_mode"',
				logId
			])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "not_attempted_preview_mode" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: null,
					launchKey: null,
					body: {
						lis_outcome_service_url: null,
						lis_result_sourcedid: null
					},
					result: {
						launchId: null,
						scoreSent: null,
						status: 'not_attempted_preview_mode',
						statusDetails: null,
						gradebookStatus: 'ok_preview_mode',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})
		})
	})

	test('null score in preview mode results in "not_attempted_preview_mode" and "ok_preview_mode"', () => {
		mockSendAssessScoreDBCalls(
			null,
			null,
			moment().toISOString(),
			false,
			true,
			'testkey',
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id', true).then(() => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"null", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"true"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual(['LTI not sending preview score', logId])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_preview_mode"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_preview_mode" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_preview_mode',
						statusDetails: null,
						gradebookStatus: 'ok_preview_mode',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})
		})
	})

	test('invalid score in preview mode results in "not_attempted_preview_mode" and "ok_preview_mode"', () => {
		mockSendAssessScoreDBCalls(
			'doggo',
			1,
			moment().toISOString(),
			false,
			true,
			'testkey',
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id', true).then(() => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"doggo", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"true"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual(['LTI not sending preview score', logId])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_preview_mode"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_preview_mode" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_preview_mode',
						statusDetails: null,
						gradebookStatus: 'ok_preview_mode',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})
		})
	})

	test('expired launch for preview mode results in "not_attempted_preview_mode" and "ok_preview_mode"', () => {
		mockSendAssessScoreDBCalls(
			1,
			1,
			moment()
				.subtract(1, 'days')
				.toISOString(),
			true,
			true,
			'testkey',
			true,
			true
		)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id', true).then(() => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"1", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"true"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual(['LTI not sending preview score', logId])
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI gradebook status is "ok_preview_mode"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual([
				'LTI store "not_attempted_preview_mode" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[6]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'not_attempted_preview_mode',
						statusDetails: null,
						gradebookStatus: 'ok_preview_mode',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})
		})
	})

	test('getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId returns expected values', () => {
		db.manyOrNone.mockResolvedValueOnce([
			{
				assessmentId: 'assessmentid',
				assessmentScoreId: 'assessment-score-id',
				scoreSent: 'score-sent',
				sentDate: 'lti-sent-date',
				status: 'status',
				gradebookStatus: 'gradebook-status',
				statusDetails: 'status-details'
			}
		])

		return lti
			.getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId('user-id', 'draft-id')
			.then(result => {
				expect(result).toEqual({
					assessmentid: {
						assessmentId: 'assessmentid',
						assessmentScoreId: 'assessment-score-id',
						scoreSent: 'score-sent',
						sentDate: 'lti-sent-date',
						status: 'status',
						gradebookStatus: 'gradebook-status',
						statusDetails: 'status-details'
					}
				})
			})
	})

	test('getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId searches on assessment', () => {
		db.manyOrNone.mockResolvedValueOnce([
			{
				assessmentId: 'assessment-id',
				assessmentScoreId: 'assessment-score-id',
				scoreSent: 'score-sent',
				sentDate: 'lti-sent-date',
				status: 'status',
				gradebookStatus: 'gradebook-status',
				statusDetails: 'status-details'
			}
		])

		return lti
			.getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId(
				'user-id',
				'draft-id',
				'resource-link-id',
				'assessment-id',
				false
			)
			.then(result => {
				expect(result).toEqual({
					'assessment-id': {
						assessmentId: 'assessment-id',
						assessmentScoreId: 'assessment-score-id',
						scoreSent: 'score-sent',
						sentDate: 'lti-sent-date',
						status: 'status',
						gradebookStatus: 'gradebook-status',
						statusDetails: 'status-details'
					}
				})
			})
	})

	test('getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId returns empty object when nothing returned from database', () => {
		expect.hasAssertions()
		db.manyOrNone.mockResolvedValueOnce(null)

		return lti
			.getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId('user-id', 'draft-id')
			.then(result => {
				expect(result).toEqual({})
			})
	})

	test('getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId throws errors', async () => {
		expect.hasAssertions()
		db.manyOrNone.mockRejectedValueOnce('mock-reject-error')
		try {
			await lti.getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId('user-id', 'draft-id')
		} catch (e) {
			expect(logger.error).toHaveBeenCalledWith(
				'Error in getLTIStatesByAssessmentIdForUserAndDraftAndResourceLinkId'
			)
			expect(logger.error).toHaveBeenCalledWith('mock-reject-error')
			expect(e).toBe('mock-reject-error')
		}
	})

	test('getOutcomeServiceForLaunch returns error if unexpected error occurs', () => {
		// reqVars should be a plain js object but by making it an instance of
		// this class below I can cause an error to be thrown when getOutcomeServiceForLaunch
		// tries to get lis_outcome_service_url. I just need to get some error to be
		// thrown in getOutcomeServiceForLaunch so that it can be caught.

		const rtn = lti.getOutcomeServiceForLaunch({
			key: 'testkey',
			reqVars: new MockedBadReqVars()
		})

		expect(rtn.error.message).toBe('Some Unexpected Error')
	})

	test('sendReplaceResultRequest returns false when OutcomeService returns error, logs error', () => {
		OutcomeService.__setNextSendReplaceResultError(new Error('Internal Outcome Service Error'))
		// OutcomeService.__setNextSendReplaceResultReturn('rv')

		const os = new OutcomeService()
		os.service_url = 'service-url'

		return lti.sendReplaceResultRequest(os, 1).then(result => {
			expect(result).toBe(false)
			expect(logger.info).toHaveBeenCalledWith('LTI sendReplaceResult to "service-url" with "1"')
			expect(logger.info).toHaveBeenCalledWith(
				'LTI sendReplaceResult threw error: "Error: Internal Outcome Service Error"'
			)
		})
	})

	test('insertReplaceResultEvent calls insertEvent', () => {
		insertEvent.mockResolvedValueOnce('inserted')

		lti.insertReplaceResultEvent('mockUserId', 'mockDraftId', {}, {}, 'mockLTIResult').then(() => {
			expect(insertEvent).toHaveBeenCalled()
		})
	})

	test('insertReplaceResultEvent catches error', () => {
		insertEvent.mockRejectedValueOnce(new Error('mock Error'))

		return lti
			.insertReplaceResultEvent('mockUserId', 'mockDraftId', {}, {}, 'mockLTIResult')
			.then(() => {
				expect(logger.error).toHaveBeenCalledWith(
					'There was an error inserting the lti event:',
					new Error('mock Error')
				)
			})
	})

	test('logAndGetStatusForError logs unexpected error', () => {
		// All other errors are tested through other methods

		const result = lti.logAndGetStatusForError(new Error('Mock Error'), {}, logId)
		expect(result).toEqual({
			status: 'error_unexpected',
			statusDetails: { message: 'Mock Error' }
		})
	})

	test('sendHighestAssessmentScore fails and logs as expected', () => {
		mockSendAssessScoreDBCalls(100, 1, moment().toISOString(), true, true, 'testkey', false)
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: 'lis_outcome_service_url',
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: 1,
						status: 'success',
						statusDetails: null,
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'error',
						ltiAssessmentScoreId: null,
						outcomeServiceURL: 'lis_outcome_service_url'
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: 1,
				status: 'success',
				statusDetails: null,
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'error',
				ltiAssessmentScoreId: null,
				outcomeServiceURL: 'lis_outcome_service_url'
			})
		})
	})

	test('unexpected error works as expected', () => {
		mockSendAssessScoreDBCalls(100, 1, moment().toISOString(), true, 'error')
		mockDate()
		const mockDraft = {
			draftId: 'draft-id',
			contentId: 'content-id'
		}

		return lti.sendHighestAssessmentScore('user-id', mockDraft, 'assessment-id').then(result => {
			expect(logger.info.mock.calls[0]).toEqual([
				'LTI begin sendHighestAssessmentScore for userId:"user-id", draftId:"draft-id", assessmentId:"assessment-id"',
				logId
			])
			expect(logger.info.mock.calls[1]).toEqual([
				'LTI found assessment score. Details: user:"user-id", draft:"draft-id", score:"100", assessmentScoreId:"assessment-score-id", attemptId:"attempt-id", preview:"false"',
				logId
			])
			expect(logger.info.mock.calls[2]).toEqual([
				'LTI launch with id:"launch-id" retrieved!',
				logId
			])
			expect(logger.info.mock.calls[3]).toEqual([
				'LTI gradebook status is "ok_gradebook_matches_assessment_score"',
				logId
			])
			expect(logger.error.mock.calls[0][0]).toBe(
				'LTI bad error, was **unexpected** :( Stack trace:'
			)
			expect(logger.info.mock.calls[4]).toEqual([
				'LTI store "error_unexpected" success - id:"new-lti-assessment-score-id"',
				logId
			])
			expect(logger.info.mock.calls[5]).toEqual(['LTI complete', logId])

			expect(insertEvent).lastCalledWith({
				action: 'lti:replaceResult',
				actorTime: 'MOCKED-ISO-DATE-STRING',
				payload: {
					launchId: 'launch-id',
					launchKey: 'testkey',
					body: {
						lis_outcome_service_url: null, // Shouldn't be null but is due to MockedBadReqVars
						lis_result_sourcedid: 'lis_result_sourcedid'
					},
					result: {
						launchId: 'launch-id',
						scoreSent: null,
						status: 'error_unexpected',
						statusDetails: { message: 'Some Unexpected Error' },
						gradebookStatus: 'ok_gradebook_matches_assessment_score',
						dbStatus: 'recorded',
						ltiAssessmentScoreId: 'new-lti-assessment-score-id',
						outcomeServiceURL: null
					}
				},
				userId: 'user-id',
				ip: '',
				eventVersion: '2.1.0',
				metadata: {},
				draftId: 'draft-id',
				isPreview: false,
				contentId: 'content-id'
			})

			expect(result).toEqual({
				launchId: 'launch-id',
				scoreSent: null,
				status: 'error_unexpected',
				statusDetails: { message: 'Some Unexpected Error' },
				gradebookStatus: 'ok_gradebook_matches_assessment_score',
				dbStatus: 'recorded',
				ltiAssessmentScoreId: 'new-lti-assessment-score-id',
				outcomeServiceURL: null
			})
		})
	})

	test('submits an LTI 1.3 assignment score through the launch line item', async () => {
		const now = moment().toISOString()
		const assessmentScore = {
			id: 'assessment-score-id',
			userId: 'user-id',
			draftId: 'draft-id',
			contentId: 'content-id',
			assessmentId: 'assessment-id',
			attemptId: 'attempt-id',
			score: 80,
			isPreview: false
		}
		db.one
			.mockResolvedValueOnce(assessmentScore)
			.mockResolvedValueOnce({ id: 'ags-score-record-id' })
		db.oneOrNone.mockResolvedValueOnce(null).mockResolvedValueOnce({
			id: 'launch-id',
			data: {
				obojoboLti1p3: {
					launchContext: 'signed-launch-context',
					lineItemId: null,
					scoreImportable: true
				},
				'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
					lineitem: 'ags-line-item-id',
					lineitems: 'https://canvas.example/line_items'
				}
			},
			lti_key: 'canvas-client-id',
			created_at: now,
			draft_content_id: 'content-id'
		})
		insertEvent.mockResolvedValue(true)

		const lineItem = { id: 'ags-line-item-id', scoreMaximum: 100 }
		const submitScore = jest.fn().mockResolvedValue({})
		const context = {
			idToken: { services: { assignmentAndGrades: { lineItemId: lineItem.id } } },
			grading: {
				isAvailable: () => true,
				getLineItemById: jest.fn().mockResolvedValue(lineItem),
				submitScore
			}
		}
		mockLti13Provider = { getLaunchContext: jest.fn().mockResolvedValue(context) }

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id', getTitle: () => 'Draft' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(mockLti13Provider.getLaunchContext).toHaveBeenCalledWith('signed-launch-context')
		expect(submitScore).toHaveBeenCalledWith(lineItem.id, {
			scoreGiven: 80,
			scoreMaximum: 100,
			activityProgress: 'Completed',
			gradingProgress: 'FullyGraded'
		})
		expect(result).toMatchObject({
			launchId: 'launch-id',
			scoreSent: 0.8,
			status: 'success',
			gradebookStatus: 'ok_gradebook_matches_assessment_score',
			dbStatus: 'recorded'
		})
	})

	test('does not attempt AGS when a launch has a line-items endpoint but no line-item ID', async () => {
		const now = moment().toISOString()
		db.one
			.mockResolvedValueOnce({
				id: 'assessment-score-id',
				userId: 'user-id',
				draftId: 'draft-id',
				contentId: 'content-id',
				assessmentId: 'assessment-id',
				attemptId: 'attempt-id',
				score: 75,
				isPreview: false
			})
			.mockResolvedValueOnce({ id: 'ags-score-record-id' })
		db.oneOrNone.mockResolvedValueOnce(null).mockResolvedValueOnce({
			id: 'launch-without-line-item-id',
			data: {
				obojoboLti1p3: {
					launchContext: 'signed-module-context',
					lineItemId: null,
					scoreImportable: true
				},
				'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
					lineitems: 'https://canvas.example/line_items'
				}
			},
			lti_key: 'canvas-client-id',
			created_at: now,
			draft_content_id: 'content-id'
		})
		insertEvent.mockResolvedValue(true)
		const getLaunchContext = jest.fn()
		mockLti13Provider = { getLaunchContext }

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id', getTitle: () => 'Draft' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(getLaunchContext).not.toHaveBeenCalled()
		expect(result).toMatchObject({
			scoreSent: null,
			status: 'not_attempted_no_outcome_service_for_launch',
			gradebookStatus: 'ok_no_outcome_service',
			dbStatus: 'recorded'
		})
		expect(db.one).toHaveBeenLastCalledWith(
			expect.stringContaining('INSERT INTO lti_assessment_scores'),
			expect.objectContaining({
				scoreSent: null,
				scoreSentStatus: 'not_attempted_no_outcome_service_for_launch',
				gradebookStatus: 'ok_no_outcome_service'
			})
		)
	})

	test('does not send an AGS score for a module item launch even when score import is enabled', async () => {
		const now = moment().toISOString()
		db.one
			.mockResolvedValueOnce({
				id: 'assessment-score-id',
				userId: 'user-id',
				draftId: 'draft-id',
				contentId: 'content-id',
				assessmentId: 'assessment-id',
				attemptId: 'attempt-id',
				score: 80,
				isPreview: false
			})
			.mockResolvedValueOnce({ id: 'ags-score-record-id' })
		db.oneOrNone.mockResolvedValueOnce(null).mockResolvedValueOnce({
			id: 'module-launch-id',
			data: {
				obojoboLti1p3: {
					launchContext: 'signed-module-context',
					lineItemId: null,
					scoreImportable: true
				}
			},
			lti_key: 'canvas-client-id',
			created_at: now,
			draft_content_id: 'content-id'
		})
		insertEvent.mockResolvedValue(true)

		const getLaunchContext = jest.fn()
		mockLti13Provider = { getLaunchContext }

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id', getTitle: () => 'Draft' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(getLaunchContext).not.toHaveBeenCalled()
		expect(result.status).toBe('not_attempted_no_outcome_service_for_launch')
		expect(result.scoreSent).toBeNull()
		expect(result.gradebookStatus).toBe('ok_no_outcome_service')
		expect(db.one).toHaveBeenLastCalledWith(
			expect.stringContaining('INSERT INTO lti_assessment_scores'),
			expect.objectContaining({
				scoreSent: null,
				scoreSentStatus: 'not_attempted_no_outcome_service_for_launch',
				gradebookStatus: 'ok_no_outcome_service'
			})
		)
	})

	test('sendHighestAssessmentScore errors when LTI 1.3 provider is not initialized', async () => {
		const now = moment().toISOString()
		mockLti13Provider = null
		mockSendAssessScoreDBCalls(100, null, now, true, true)

		db.oneOrNone.mockReset()
		db.oneOrNone
			.mockResolvedValueOnce(null) // no prior successful send
			.mockResolvedValueOnce({
				id: 'lti13-launch-id',
				data: {
					obojoboLti1p3: {
						launchContext: 'signed-launch-context',
						lineItemId: 'ags-line-item-id',
						scoreImportable: true
					},
					'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
						lineitem: 'ags-line-item-id'
					}
				},
				lti_key: 'canvas-client-id',
				created_at: now,
				draft_content_id: 'content-id'
			})

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(result.status).toBe('error_replace_result_failed')
		expect(result.gradebookStatus).toBe('error_newer_assessment_score_unsent')
		expect(result.dbStatus).toBe('recorded')
		expect(logger.error).toHaveBeenCalledWith(
			'LTI AGS score submission failed',
			expect.objectContaining({ message: 'LTI 1.3 provider is not initialized' })
		)
	})

	test('resolveAgsLineItem errors when AGS is not available for a given LTI launch', async () => {
		const context = {
			idToken: { services: { assignmentAndGrades: { lineItemId: 'ags-line-item-id' } } },
			grading: {
				isAvailable: () => false,
				getLineItemById: jest.fn(),
				submitScore: jest.fn()
			}
		}
		mockLti13Provider = { getLaunchContext: jest.fn().mockResolvedValue(context) }

		const now = moment().toISOString()
		mockSendAssessScoreDBCalls(100, null, now, true, true)

		db.oneOrNone.mockReset()
		db.oneOrNone
			.mockResolvedValueOnce(null) // no prior successful send
			.mockResolvedValueOnce({
				id: 'lti13-launch-id',
				data: {
					obojoboLti1p3: {
						launchContext: 'signed-launch-context',
						lineItemId: 'ags-line-item-id',
						scoreImportable: true
					},
					'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
						lineitem: 'ags-line-item-id'
					}
				},
				lti_key: 'canvas-client-id',
				created_at: now,
				draft_content_id: 'content-id'
			})

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(result.status).toBe('error_replace_result_failed')
		expect(result.gradebookStatus).toBe('error_newer_assessment_score_unsent')
		expect(result.dbStatus).toBe('recorded')
		expect(logger.error).toHaveBeenCalledWith(
			'LTI AGS score submission failed',
			expect.objectContaining({ message: 'AGS is not available for this LTI launch' })
		)
	})

	test('resolveAgsLineItem errors when an AGS line item has a non-finite maximum score', async () => {
		const context = {
			idToken: { services: { assignmentAndGrades: { lineItemId: 'ags-line-item-id' } } },
			grading: {
				isAvailable: () => true,
				getLineItemById: jest.fn().mockResolvedValue({ scoreMaximum: Infinity }),
				submitScore: jest.fn()
			}
		}
		mockLti13Provider = { getLaunchContext: jest.fn().mockResolvedValue(context) }

		const now = moment().toISOString()
		mockSendAssessScoreDBCalls(100, null, now, true, true)

		db.oneOrNone.mockReset()
		db.oneOrNone
			.mockResolvedValueOnce(null) // no prior successful send
			.mockResolvedValueOnce({
				id: 'lti13-launch-id',
				data: {
					obojoboLti1p3: {
						launchContext: 'signed-launch-context',
						lineItemId: 'ags-line-item-id',
						scoreImportable: true
					},
					'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
						lineitem: 'ags-line-item-id'
					}
				},
				lti_key: 'canvas-client-id',
				created_at: now,
				draft_content_id: 'content-id'
			})

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(result.status).toBe('error_replace_result_failed')
		expect(result.gradebookStatus).toBe('error_newer_assessment_score_unsent')
		expect(result.dbStatus).toBe('recorded')
		expect(logger.error).toHaveBeenCalledWith(
			'LTI AGS score submission failed',
			expect.objectContaining({ message: 'AGS line item has an invalid score maximum' })
		)
	})
	test('resolveAgsLineItem errors when an AGS line item has an negative maximum score', async () => {
		const context = {
			idToken: { services: { assignmentAndGrades: { lineItemId: 'ags-line-item-id' } } },
			grading: {
				isAvailable: () => true,
				getLineItemById: jest.fn().mockResolvedValue({ scoreMaximum: -1 }),
				submitScore: jest.fn()
			}
		}
		mockLti13Provider = { getLaunchContext: jest.fn().mockResolvedValue(context) }

		const now = moment().toISOString()
		mockSendAssessScoreDBCalls(100, null, now, true, true)

		db.oneOrNone.mockReset()
		db.oneOrNone
			.mockResolvedValueOnce(null) // no prior successful send
			.mockResolvedValueOnce({
				id: 'lti13-launch-id',
				data: {
					obojoboLti1p3: {
						launchContext: 'signed-launch-context',
						lineItemId: 'ags-line-item-id',
						scoreImportable: true
					},
					'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
						lineitem: 'ags-line-item-id'
					}
				},
				lti_key: 'canvas-client-id',
				created_at: now,
				draft_content_id: 'content-id'
			})

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(result.status).toBe('error_replace_result_failed')
		expect(result.gradebookStatus).toBe('error_newer_assessment_score_unsent')
		expect(result.dbStatus).toBe('recorded')
		expect(logger.error).toHaveBeenCalledWith(
			'LTI AGS score submission failed',
			expect.objectContaining({ message: 'AGS line item has an invalid score maximum' })
		)
	})

	test('sendAgsScore errors when a launch has no launch context', async () => {
		const context = {
			idToken: { services: { assignmentAndGrades: { lineItemId: 'ags-line-item-id' } } },
			grading: {
				isAvailable: () => true,
				getLineItemById: jest.fn(),
				submitScore: jest.fn()
			}
		}
		mockLti13Provider = { getLaunchContext: jest.fn().mockResolvedValue(context) }

		const now = moment().toISOString()
		mockSendAssessScoreDBCalls(100, null, now, true, true)

		db.oneOrNone.mockReset()
		db.oneOrNone
			.mockResolvedValueOnce(null) // no prior successful send
			.mockResolvedValueOnce({
				id: 'lti13-launch-id',
				data: {
					obojoboLti1p3: {
						launchContext: null,
						lineItemId: 'ags-line-item-id',
						scoreImportable: true
					},
					'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
						lineitem: 'ags-line-item-id'
					}
				},
				lti_key: 'canvas-client-id',
				created_at: now,
				draft_content_id: 'content-id'
			})

		const result = await lti.sendHighestAssessmentScore(
			'user-id',
			{ draftId: 'draft-id', contentId: 'content-id' },
			'assessment-id',
			false,
			'resource-link-id'
		)

		expect(result.status).toBe('error_replace_result_failed')
		expect(result.gradebookStatus).toBe('error_newer_assessment_score_unsent')
		expect(result.dbStatus).toBe('recorded')
		expect(logger.error).toHaveBeenCalledWith(
			'LTI AGS score submission failed',
			expect.objectContaining({ message: 'No launch found' })
		)
	})
})
