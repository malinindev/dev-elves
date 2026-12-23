/** A wait or a time limit in milliseconds; the tests shorten it through the environment. */
export const paced = (name: 'EW_POLL_MS' | 'EW_WAIT_MS' | 'EW_TRIAL_MS' | 'EW_MCP_FIRST_MS' | 'EW_MCP_RECONNECT_MS' | 'EW_MCP_WAIT_MS' | 'EW_QA_SCENARIO_MS', usual: number) => Number(process.env[name] ?? usual);
