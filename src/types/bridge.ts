export type ProxyMode = 'auto' | 'direct' | 'proxy';

export interface RpcConfig {
  l1RpcUrl: string;
  l2RpcUrl: string;
  l1SbOverride: string;
  proxyMode: ProxyMode;
  concurrency: number;
}

export interface ChainEndpointMeta {
  chainId: number;
  name: string;
  latestBlock: number;
  explorerUrl: string | null;
}

export interface GateCheckItem {
  id: string;
  label: string;
  target: 'L1SB' | 'L1CDM' | 'Portal' | 'Wiring';
  passed: boolean | null;
  detail: string;
}

export interface ActualFinalizeSample {
  txHash: string;
  blockNumber: number;
  eventName: 'ERC20BridgeFinalized' | 'ERC20WithdrawalFinalized';
  l1TokenAddress: string;
  l2TokenAddress: string;
  bridgeFrom: string;
  bridgeTo: string | null;
  amountRaw: string | null;
  amountFormatted: string | null;
  txFetched: boolean;
  l1TxFrom: string | null;
  l1TxTo: string | null;
  entryFunction: string | null;
  portalTxSender: string | null;
  portalTxTarget: string | null;
  xDomainSender: string | null;
  xDomainTarget: string | null;
  l1SbCaller: string | null;
  decodeMethod: 'portal_calldata' | 'cdm_calldata' | 'nested_calldata' | 'log_only';
}

export interface ProtocolGateReport {
  verdict: 'OPEN' | 'PAUSED' | 'PARTIAL';
  l1StandardBridge: {
    address: string;
    paused: boolean | null;
    messenger: string | null;
    otherBridge: string | null;
    messengerMatchesL1Cdm: boolean | null;
    otherBridgeMatchesL2Sb: boolean | null;
    ethBalanceWei: string;
    ethBalanceFormatted: string;
    deployBlock: number;
  };
  l1CrossDomainMessenger: {
    address: string;
    paused: boolean | null;
    portal: string | null;
    otherMessenger: string | null;
    portalMatches: boolean | null;
    otherMessengerMatchesL2Cdm: boolean | null;
    superchainConfig: string | null;
  };
  optimismPortal: {
    address: string | null;
    paused: boolean | null;
    guardian: string | null;
    superchainConfig: string | null;
    disputeGameFactory: string | null;
    respectedGameType: number | null;
    respectedGameTypeLabel: string | null;
    proofMaturityDelaySeconds: number | null;
    disputeGameFinalityDelaySeconds: number | null;
    ethBalanceWei: string | null;
    ethBalanceFormatted: string | null;
    ethLockboxAddress: string | null;
    ethLockboxBalanceWei: string | null;
    ethLockboxBalanceFormatted: string | null;
  };
  l2Predeploys: {
    l2StandardBridge: string;
    l2CrossDomainMessenger: string;
    l2ToL1MessagePasser: string;
    reportedOtherBridge: string | null;
    reportedOtherMessenger: string | null;
  };
  latestFinalizeSample: ActualFinalizeSample | null;
  checks: GateCheckItem[];
}

export type PairGateStatus = 'OPEN' | 'RESTRICTED' | 'EMPTY';

export type PairGateIssueCode =
  | 'PROTOCOL_PAUSED'
  | 'L1_TOKEN_PAUSED'
  | 'UNDERCOLLATERALIZED'
  | 'SHARED_VAULT_DEFICIT'
  | 'NO_L2_CONTRACT'
  | 'REMOTE_TOKEN_MISMATCH'
  | 'L2_BRIDGE_MISMATCH'
  | 'SUPPLY_EXCEEDS_DEPOSIT';

export interface BridgedTokenPair {
  pairId: string;
  index: number;
  l1Token: {
    address: string;
    symbol: string;
    name: string;
    decimals: number;
    hasCode: boolean;
    paused: boolean | null;
    priceUsd: number | null;
    bridgeBalanceRaw: string;
    bridgeBalanceFormatted: string;
    bridgeBalanceUsd: number | null;
    totalScheduledDepositsRaw: string;
    totalScheduledDepositsFormatted: string;
  };
  l2Token: {
    address: string;
    symbol: string;
    name: string;
    decimals: number;
    hasCode: boolean;
    totalSupplyRaw: string;
    totalSupplyFormatted: string;
    totalSupplyUsd: number | null;
    remoteToken: string | null;
    bridge: string | null;
  };
  depositRaw: string;
  depositFormatted: string;
  depositUsd: number | null;
  vaultSurplusRaw: string;
  vaultSurplusFormatted: string;
  vaultSurplusUsd: number | null;
  collateralCoveragePct: number | null;
  balanceToDemandRatio: number | null;
  depositEventCount: number;
  finalizeEventCount: number;
  latestFinalize: ActualFinalizeSample | null;
  firstSeenBlock: number;
  lastSeenBlock: number;
  gate: {
    status: PairGateStatus;
    withdrawable: boolean;
    issues: PairGateIssueCode[];
    summary: string;
    checks: {
      hasDeposit: boolean;
      protocolNotPaused: boolean;
      l1VaultSolvent: boolean;
      l1TokenNotPaused: boolean;
      l2HasContract: boolean;
      l2RemoteTokenMatches: boolean;
      l2BridgeMatches: boolean;
    };
  };
}

export type AccountCodeKind = 'EOA' | 'EIP7702_DELEGATED_EOA' | 'CONTRACT' | 'UNKNOWN';

export type Eip7702Verdict =
  | 'TYPE4_AND_DELEGATED'
  | 'TYPE4_SETCODE_TX'
  | 'DELEGATED_EOA'
  | 'STANDARD_EOA'
  | 'SMART_CONTRACT'
  | 'UNINSPECTED';

export interface AccountCodeClassification {
  address: string;
  kind: AccountCodeKind;
  delegateAddress: string | null;
  codeSizeBytes: number;
}

export interface DepositTxRecord {
  txHash: string;
  blockNumber: number;
  logIndex: number;
  eventName: 'ERC20BridgeInitiated' | 'ERC20DepositInitiated';
  l1TokenAddress: string;
  l1Symbol: string;
  l2TokenAddress: string;
  l2Symbol: string;
  decimals: number;
  amountRaw: string;
  amountFormatted: string;
  amountUsd: number | null;
  eventFrom: string;
  eventTo: string | null;
  l1TxFrom: string | null;
  l1TxTo: string | null;
  txType: string | null;
  txMethodSelector: string | null;
  txMethodLabel: string | null;
  authorizationCount: number;
  authorizationTargets: string[];
  l1TxFromAccount: AccountCodeClassification | null;
  eventFromAccount: AccountCodeClassification | null;
  l2ToAccount: AccountCodeClassification | null;
  eip7702Verdict: Eip7702Verdict;
  isEip7702: boolean;
  eip7702DelegateAddresses: string[];
}

export interface TokenDepositSummary {
  l1TokenAddress: string;
  l1Symbol: string;
  l1Name: string;
  decimals: number;
  priceUsd: number | null;
  l2TokenAddresses: string[];
  l2Symbols: string[];
  totalDepositTxCount: number;
  totalDepositLogCount: number;
  uniqueDepositorCount: number;
  cumulativeDepositedRaw: string;
  cumulativeDepositedFormatted: string;
  cumulativeDepositedUsd: number | null;
  currentDepositBalanceRaw: string;
  currentDepositBalanceFormatted: string;
  currentDepositBalanceUsd: number | null;
  currentActualVaultRaw: string;
  currentActualVaultFormatted: string;
  currentActualVaultUsd: number | null;
  totalFinalizeTxCount: number;
  cumulativeFinalizedRaw: string;
  cumulativeFinalizedFormatted: string;
  cumulativeFinalizedUsd: number | null;
  l2TotalSupplyFormatted: string;
  l2TotalSupplyUsd: number | null;
  dailyDepositDemandFormatted: string;
  dailyDepositDemandUsd: number | null;
  activeDays: number;
  balanceToL2SupplyRatio: number | null;
  balanceToFinalizedRatio: number | null;
  balanceDaysOfDemand: number | null;
  firstDepositBlock: number;
  lastDepositBlock: number;
  inspectedTxCount: number;
  eip7702TxCount: number;
  type4SetCodeTxCount: number;
  delegatedEoaTxCount: number;
  standardEoaTxCount: number;
  smartContractTxCount: number;
  eip7702RatioPct: number | null;
  observedDelegates: string[];
  recentDepositTxs: DepositTxRecord[];
}

export interface DepositTxAnalysisReport {
  inspectedTxCount: number;
  inspectedUniqueAddresses: number;
  eip7702TxCount: number;
  type4SetCodeTxCount: number;
  delegatedEoaTxCount: number;
  standardEoaTxCount: number;
  smartContractTxCount: number;
  tokensWithEip7702Count: number;
  uniqueObservedDelegates: string[];
  tokenSummaries: TokenDepositSummary[];
  recentInspectedTxs: DepositTxRecord[];
}

export type ScanPhase =
  | 'idle'
  | 'discovering'
  | 'finding_deploy_block'
  | 'scanning_logs'
  | 'enriching_tokens'
  | 'decoding_finalize'
  | 'inspecting_deposits'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface ScanProgressState {
  phase: ScanPhase;
  percent: number;
  message: string;
  scannedBlocks: number;
  totalBlocksToScan: number;
  logsFound: number;
  finalizeLogsFound: number;
  uniquePairsFound: number;
  rpcRequestsCount: number;
  elapsedMs: number;
  recentLogs: string[];
  error?: string;
}

export interface InspectionResult {
  generatedAt: string;
  scanDurationMs: number;
  l1Chain: ChainEndpointMeta;
  l2Chain: ChainEndpointMeta;
  protocolGates: ProtocolGateReport;
  summary: {
    totalEnumeratedPairs: number;
    activeDepositPairs: number;
    openGatePairs: number;
    restrictedGatePairs: number;
    emptyDepositPairs: number;
    pairsWithFinalizeHistory: number;
    totalDepositEventsScanned: number;
    totalFinalizeEventsScanned: number;
    hasUsdValuation: boolean;
    pricedUniqueTokenCount: number;
    unpricedActivePairCount: number;
    l1SbActualVaultTotalUsd: number | null;
    l1SbDepositsTotalUsd: number | null;
    openGateDepositsUsd: number | null;
    restrictedGateDepositsUsd: number | null;
    vaultMinusDepositsUsd: number | null;
    l1SbEthBalanceFormatted: string;
    portalEthBalanceFormatted: string | null;
    ethLockboxBalanceFormatted: string | null;
  };
  pairs: BridgedTokenPair[];
  depositTxReport: DepositTxAnalysisReport;
}
