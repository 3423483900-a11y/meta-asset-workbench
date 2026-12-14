import { fixtureHandlers } from './bm-fixtures.mjs';
import { createBmWorkbench } from './bm-workbench.mjs';

export { fixtureHandlers };

function hydrateOpsQueues(props) {
  return createBmWorkbench(props);
}

export default {
  id: 'bm',
  label: 'BM 管理',
  roles: ['A', 'B'],
  hydrateOpsQueues
};
