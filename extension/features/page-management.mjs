import { fixtureHandlers } from './page-fixtures.mjs';
import { createPageWorkbench } from './page-workbench.mjs';

export { fixtureHandlers };

function hydrateOpsQueues(props) {
  return createPageWorkbench(props);
}

export default {
  id: 'page',
  label: '主页管理',
  roles: ['A', 'B'],
  hydrateOpsQueues
};
