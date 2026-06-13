/**
 * Token Price Snapshot — Chainlink CRE workflow (TypeScript)
 *
 * In a single HTTP-triggered execution this workflow:
 *   1. Accepts a JSON body `{ "token": "ETH" }`.
 *   2. Reads the current USD price of that token from a Chainlink Data Feed on Sepolia
 *      via the EVM Read capability (`latestRoundData()` on the aggregator proxy).
 *   3. Determines the block number at which that answer was last updated by locating the
 *      aggregator's `AnswerUpdated` event (EVM Read / `filterLogs`).
 *   4. Writes the resulting Record on-chain via the EVM Write capability (signed report
 *      -> Chainlink Forwarder -> SnapshotConsumer.onReport).
 *
 * The on-chain Record is { token, price, blockNumber, timestamp } where:
 *   - price       = feed answer (raw, feed-native decimals)
 *   - timestamp   = feed `updatedAt` (Unix seconds)
 *   - blockNumber = block in which the feed answer was last updated
 */
import {
	bigintToProtoBigInt,
	bytesToHex,
	decodeJson,
	encodeCallMsg,
	EVMClient,
	getNetwork,
	handler,
	hexToBase64,
	HTTPCapability,
	LAST_FINALIZED_BLOCK_NUMBER,
	protoBigIntToBigint,
	Runner,
	type HTTPPayload,
	type Runtime,
} from '@chainlink/cre-sdk'
import {
	type Address,
	decodeFunctionResult,
	encodeAbiParameters,
	encodeFunctionData,
	getAddress,
	parseAbiParameters,
	toEventSelector,
	zeroAddress,
} from 'viem'
import { z } from 'zod'
import { aggregatorV3Abi, ANSWER_UPDATED_SIGNATURE } from './contracts/abi'

const configSchema = z.object({
	// Chain selector name understood by the CRE SDK / chain-selectors.
	chainName: z.string(),
	// Deployed SnapshotConsumer address (the EVM Write target / report receiver).
	consumerAddress: z.string(),
	// Gas limit for the on-chain write.
	gasLimit: z.string(),
	// Approximate seconds per block, used to bound the AnswerUpdated log search window.
	blockTimeSeconds: z.number().positive(),
	// Extra block margin added on each side of the estimated update-block window.
	logSearchMargin: z.number().int().nonnegative(),
	// Map of supported token symbol -> Chainlink Data Feed proxy address on the chain.
	feeds: z.record(z.string(), z.string()),
})

type Config = z.infer<typeof configSchema>

const httpInputSchema = z.object({
	token: z.string().min(1),
})

type SnapshotResult = {
	token: string
	price: string
	blockNumber: string
	timestamp: string
	feed: string
	txHash: string
}

const initWorkflow = (config: Config) => {
	const http = new HTTPCapability()
	// Empty trigger config -> no authorization required, suitable for local simulation.
	// For a deployed workflow, configure `authorizedKeys` here.
	return [handler(http.trigger({}), onHttpTrigger)]
}

const onHttpTrigger = (runtime: Runtime<Config>, payload: HTTPPayload): SnapshotResult => {
	const config = runtime.config

	// --- 1. Parse the HTTP body: { "token": "ETH" } ---
	if (!payload.input || payload.input.length === 0) {
		throw new Error('Empty HTTP request: expected a JSON body like {"token":"ETH"}')
	}
	const { token } = httpInputSchema.parse(decodeJson(payload.input))
	const symbol = token.toUpperCase()
	runtime.log(`Received request for token: ${symbol}`)

	const feedAddress = config.feeds[symbol]
	if (!feedAddress) {
		const supported = Object.keys(config.feeds).join(', ')
		throw new Error(`No Chainlink Data Feed configured for token "${symbol}". Supported: ${supported}`)
	}

	// --- Resolve the network / EVM client ---
	const network = getNetwork({ chainFamily: 'evm', chainSelectorName: config.chainName })
	if (!network) {
		throw new Error(`Unknown chain name: ${config.chainName}`)
	}
	const evmClient = new EVMClient(network.chainSelector.selector)
	const feed = getAddress(feedAddress) as Address

	// --- 2. EVM Read: current price + updatedAt from the Data Feed ---
	const { answer, updatedAt, roundId } = readLatestRoundData(runtime, evmClient, feed)
	if (answer <= 0n) {
		throw new Error(`Chainlink feed returned a non-positive price (${answer}) for ${symbol}`)
	}
	const price = answer // uint256-safe; prices are positive
	runtime.log(`Feed ${feed} -> price=${price}, updatedAt=${updatedAt}, roundId=${roundId}`)

	// --- 3. EVM Read: block number at which this answer was last updated ---
	const blockNumber = findAnswerUpdatedBlock(runtime, evmClient, feed, updatedAt, config)
	runtime.log(`Answer last updated at block: ${blockNumber}`)

	// --- 4. EVM Write: store the Record on-chain via the Forwarder ---
	const txHash = writeSnapshot(runtime, evmClient, config, {
		token: symbol,
		price,
		blockNumber,
		timestamp: updatedAt,
	})

	const result: SnapshotResult = {
		token: symbol,
		price: price.toString(),
		blockNumber: blockNumber.toString(),
		timestamp: updatedAt.toString(),
		feed,
		txHash,
	}
	runtime.log(`Snapshot complete: ${JSON.stringify(result)}`)
	return result
}

/** EVM Read: `latestRoundData()` on the aggregator proxy. */
const readLatestRoundData = (
	runtime: Runtime<Config>,
	evmClient: EVMClient,
	feed: Address,
): { roundId: bigint; answer: bigint; updatedAt: bigint } => {
	const callData = encodeFunctionData({ abi: aggregatorV3Abi, functionName: 'latestRoundData' })
	const reply = evmClient
		.callContract(runtime, {
			call: encodeCallMsg({ from: zeroAddress, to: feed, data: callData }),
			blockNumber: LAST_FINALIZED_BLOCK_NUMBER,
		})
		.result()

	const [roundId, answer, , updatedAt] = decodeFunctionResult({
		abi: aggregatorV3Abi,
		functionName: 'latestRoundData',
		data: bytesToHex(reply.data),
	}) as readonly [bigint, bigint, bigint, bigint, bigint]

	return { roundId, answer, updatedAt }
}

/** EVM Read: `aggregator()` on the proxy -> underlying OCR aggregator address. */
const readAggregatorAddress = (runtime: Runtime<Config>, evmClient: EVMClient, feed: Address): Address => {
	const callData = encodeFunctionData({ abi: aggregatorV3Abi, functionName: 'aggregator' })
	const reply = evmClient
		.callContract(runtime, {
			call: encodeCallMsg({ from: zeroAddress, to: feed, data: callData }),
			blockNumber: LAST_FINALIZED_BLOCK_NUMBER,
		})
		.result()

	return decodeFunctionResult({
		abi: aggregatorV3Abi,
		functionName: 'aggregator',
		data: bytesToHex(reply.data),
	}) as Address
}

/**
 * Determines the block number at which the feed answer was last updated.
 *
 * Chainlink aggregators emit `AnswerUpdated(int256,uint256,uint256)` on every update.
 * We resolve the underlying aggregator, estimate the update block from `updatedAt`, and
 * search a bounded window of logs for the most recent `AnswerUpdated`, returning its
 * block number. Falls back to the finalized block if no log is found, so a transient
 * gap never breaks the on-chain write.
 */
const findAnswerUpdatedBlock = (
	runtime: Runtime<Config>,
	evmClient: EVMClient,
	feed: Address,
	updatedAt: bigint,
	config: Config,
): bigint => {
	const aggregator = readAggregatorAddress(runtime, evmClient, feed)
	runtime.log(`Underlying aggregator: ${aggregator}`)

	// Finalized head gives us a deterministic upper bound and a timestamp reference.
	const headerReply = evmClient.headerByNumber(runtime, { blockNumber: LAST_FINALIZED_BLOCK_NUMBER }).result()
	const finalizedBlock = protoBigIntToBigint(headerReply.header!.blockNumber!)
	const finalizedTs = headerReply.header!.timestamp

	const blockTime = BigInt(Math.max(1, Math.round(config.blockTimeSeconds)))
	const margin = BigInt(config.logSearchMargin)
	const secondsAgo = finalizedTs > updatedAt ? finalizedTs - updatedAt : 0n
	const blocksAgo = secondsAgo / blockTime
	const estimated = finalizedBlock > blocksAgo ? finalizedBlock - blocksAgo : 0n

	let fromBlock = estimated > margin ? estimated - margin : 0n
	let toBlock = estimated + margin
	if (toBlock > finalizedBlock) {
		toBlock = finalizedBlock
	}

	const topic0 = toEventSelector(ANSWER_UPDATED_SIGNATURE)
	const reply = evmClient
		.filterLogs(runtime, {
			filterQuery: {
				addresses: [hexToBase64(aggregator)],
				topics: [{ topic: [hexToBase64(topic0)] }],
				fromBlock: bigintToProtoBigInt(fromBlock),
				toBlock: bigintToProtoBigInt(toBlock),
			},
		})
		.result()

	const logs = reply.logs ?? []
	if (logs.length === 0) {
		runtime.log(
			`No AnswerUpdated logs in blocks [${fromBlock}, ${toBlock}]; falling back to finalized block ${finalizedBlock}`,
		)
		return finalizedBlock
	}

	// The most recent AnswerUpdated at or before the finalized head is the update that
	// produced the current answer.
	let updateBlock = 0n
	for (const log of logs) {
		if (!log.blockNumber) continue
		const bn = protoBigIntToBigint(log.blockNumber)
		if (bn > updateBlock) {
			updateBlock = bn
		}
	}
	return updateBlock === 0n ? finalizedBlock : updateBlock
}

/** EVM Write: sign a report and submit it to the SnapshotConsumer via the Forwarder. */
const writeSnapshot = (
	runtime: Runtime<Config>,
	evmClient: EVMClient,
	config: Config,
	record: { token: string; price: bigint; blockNumber: bigint; timestamp: bigint },
): string => {
	// ABI-encode the Record exactly as `SnapshotConsumer` decodes it:
	//   abi.decode(report, (Record))  ==  tuple(string,uint256,uint256,uint256)
	const reportData = encodeAbiParameters(
		parseAbiParameters('string token, uint256 price, uint256 blockNumber, uint256 timestamp'),
		[record.token, record.price, record.blockNumber, record.timestamp],
	)

	runtime.log(
		`Writing snapshot to ${config.consumerAddress}: token=${record.token}, price=${record.price}, ` +
			`blockNumber=${record.blockNumber}, timestamp=${record.timestamp}`,
	)

	// Step 1: generate a DON-signed report.
	const report = runtime
		.report({
			encodedPayload: hexToBase64(reportData),
			encoderName: 'evm',
			signingAlgo: 'ecdsa',
			hashingAlgo: 'keccak256',
		})
		.result()

	// Step 2: submit the report to the consumer contract through the Forwarder.
	const writeResult = evmClient
		.writeReport(runtime, {
			receiver: config.consumerAddress,
			report,
			gasConfig: { gasLimit: config.gasLimit },
		})
		.result()

	const txHash = bytesToHex(writeResult.txHash ?? new Uint8Array(32))
	runtime.log(`Write submitted. txHash=${txHash}`)
	runtime.log(`View on Etherscan: https://sepolia.etherscan.io/tx/${txHash}`)
	return txHash
}

export async function main() {
	const runner = await Runner.newRunner<Config>({ configSchema })
	await runner.run(initWorkflow)
}
