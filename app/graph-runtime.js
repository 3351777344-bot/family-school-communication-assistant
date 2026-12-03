const { Annotation, StateGraph, START, END } = require('@langchain/langgraph');
const { withRunTree } = require('langsmith/traceable');
const { OutputError } = require('./prepare-output');

// This app's Node process handles case material. LangChain can re-read environment
// flags inside a node after replacing the async tracing context.
for (const flag of ['LANGSMITH_TRACING', 'LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING',
  'LANGCHAIN_TRACING_V2', 'LANGCHAIN_VERBOSE']) {
  process.env[flag] = 'false';
}

function invokeGraph(graph, state, context) {
  return withRunTree({ tracingEnabled: false }, () =>
    graph.invoke(state, { context, recursionLimit: 12, callbacks: [] }));
}

const generation = new StateGraph(Annotation.Root({
  messages: Annotation(),
  response: Annotation(),
  usage: Annotation({ default: () => [], reducer: (previous, next) => [...previous, ...next] }),
  failures: Annotation({ default: () => [], reducer: (previous, next) => [...previous, ...next] }),
  needsRepair: Annotation(),
  revisionSource: Annotation(),
  error: Annotation(),
  value: Annotation()
}))
  .addNode('call_model', async ({ messages, failures }, { context }) => {
    try {
      const response = await context.complete(messages);
      return { response, usage: [context.readUsage(response)] };
    } catch (error) {
      if (!failures.length) throw error;
      return { error };
    }
  })
  .addNode('validate_output', ({ response, failures, value, revisionSource }, { context }) => {
    try {
      const content = revisionSource === undefined ? response?.content
        : context.revision.apply(revisionSource, response?.content, failures[0].teamFeedback, value);
      return { value: context.validate(content), needsRepair: false };
    } catch (error) {
      if (!(error instanceof OutputError)) {
        if (!failures.length) throw error;
        return { error };
      }
      return { failures: [error], ...(failures.length ? { error } : { needsRepair: true }) };
    }
  })
  .addNode('review_candidate', async ({ value, failures }, { context }) => {
    let finding;
    try { finding = await context.reviewCandidate(value); }
    catch (error) { return { error }; }
    if (!finding) return {};
    return { failures: [finding], ...(failures.length ? { error: finding } : { needsRepair: true }) };
  })
  .addNode('build_repair', ({ messages, response, failures, value }, { context }) => {
    const error = failures[0];
    if (context.revision && error.teamFeedback) {
      return { messages: context.revision.messages(value, error.teamFeedback), revisionSource: response.content };
    }
    return { messages: [...messages, ...context.repair(error, response?.content)] };
  })
  .addEdge(START, 'call_model')
  .addConditionalEdges('call_model', ({ error }) => error ? END : 'validate_output', [END, 'validate_output'])
  .addConditionalEdges('validate_output', ({ error, needsRepair }, { context }) => {
    if (error) return END;
    if (needsRepair) return 'build_repair';
    return context.reviewCandidate ? 'review_candidate' : END;
  }, ['build_repair', 'review_candidate', END])
  .addConditionalEdges('review_candidate', ({ error, needsRepair }) =>
    !error && needsRepair ? 'build_repair' : END, ['build_repair', END])
  .addEdge('build_repair', 'call_model')
  .compile({ name: 'bounded_model_generation' });

async function generateValidated(messages, policy) {
  const result = await invokeGraph(generation, { messages }, {
    readUsage: response => response?.usage ?? null,
    ...policy
  });
  if (result.error) {
    policy.recordFailure?.(result.error, result);
    throw result.error;
  }
  const { value, usage, failures } = result;
  return { value, usage, failures };
}

module.exports = { invokeGraph, generateValidated };
