/**
 * Minimal ABIs used by the workflow.
 *
 * `aggregatorV3Abi` covers the Chainlink Data Feed proxy (AggregatorV3Interface) plus
 * two helpers used to locate the underlying aggregator and its update event:
 *   - `latestRoundData()` -> price (answer) and `updatedAt` (timestamp)
 *   - `aggregator()`      -> the underlying OCR aggregator that emits `AnswerUpdated`
 *   - `decimals()` / `description()` -> metadata for logging
 *
 * The `AnswerUpdated(int256,uint256,uint256)` event is emitted by the aggregator on
 * every answer update. Its log carries the block number we store on-chain as the
 * "block number at which the Data Feed answer was last updated".
 */
export const aggregatorV3Abi = [
	{
		name: 'latestRoundData',
		type: 'function',
		stateMutability: 'view',
		inputs: [],
		outputs: [
			{ name: 'roundId', type: 'uint80' },
			{ name: 'answer', type: 'int256' },
			{ name: 'startedAt', type: 'uint256' },
			{ name: 'updatedAt', type: 'uint256' },
			{ name: 'answeredInRound', type: 'uint80' },
		],
	},
	{
		name: 'aggregator',
		type: 'function',
		stateMutability: 'view',
		inputs: [],
		outputs: [{ name: '', type: 'address' }],
	},
	{
		name: 'decimals',
		type: 'function',
		stateMutability: 'view',
		inputs: [],
		outputs: [{ name: '', type: 'uint8' }],
	},
	{
		name: 'description',
		type: 'function',
		stateMutability: 'view',
		inputs: [],
		outputs: [{ name: '', type: 'string' }],
	},
	{
		anonymous: false,
		name: 'AnswerUpdated',
		type: 'event',
		inputs: [
			{ indexed: true, name: 'current', type: 'int256' },
			{ indexed: true, name: 'roundId', type: 'uint256' },
			{ indexed: false, name: 'updatedAt', type: 'uint256' },
		],
	},
] as const

/** Canonical signature of the aggregator's answer-update event. */
export const ANSWER_UPDATED_SIGNATURE = 'AnswerUpdated(int256,uint256,uint256)'
