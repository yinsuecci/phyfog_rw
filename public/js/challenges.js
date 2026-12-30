import { BUILD_COSTS } from './constants.js';

function leadColumn(x, top, bottom) {
  return Array.from({ length: bottom - top + 1 }, (_, i) => (
    { type: 'lead', x, y: top + i, hp: 9999 }
  ));
}

function challenge({ title, objective, hint, solution, build, count, startY, targetX, targetY, elements }) {
  const energy = 10;
  const targetHp = build === 'lens' ? energy * 2 : energy;
  return {
    title, objective, hint, solution,
    allowedBuilds: [build],
    maxBuilds: count,
    band: 'visible',
    energy,
    maxShots: 1,
    map: {
      version: '1.4',
      meta: { name: title, editor: 'challenge' },
      settings: {
        physicsMode: 'classic',
        gridSize: 12,
        cellSize: 20,
        initialEnergy: energy + BUILD_COSTS[build].baseCost * count,
        visibilityRange: 16,
        playerCount: 2,
        teamCount: 2,
        teams: [
          { id: 1, name: '蓝队', color: '#3b82f6' },
          { id: 2, name: '靶塔', color: '#ef4444' },
        ],
        winConditions: { captureAllBeacons: false, destroyEnemyMainTower: true },
      },
      players: [
        { id: 1, teamId: 1, x: 2, y: startY, angle: 0, hp: 100 },
        { id: 2, teamId: 2, x: targetX, y: targetY, angle: 180, hp: targetHp },
      ],
      elements,
      beacons: [],
    },
  };
}

export const CHALLENGES = [
  challenge({
    title: '拐角一击',
    objective: '用一面平面镜让光从 P₁ 绕过铅板，一击摧毁靶塔 P₂。',
    hint: '从 P₂ 向下看，找它和 P₁ 发射线的交点。',
    solution: '从 P₁ 向右数 6 格，放一面法线角度为 45° 的平面镜，向右发射。',
    build: 'mirror', count: 1,
    startY: 8, targetX: 8, targetY: 3,
    elements: leadColumn(5, 2, 7),
  }),
  challenge({
    title: '焦点狭缝',
    objective: '靶塔 P₂ 有 20 HP。用一枚透镜让 10 J 的光造成双倍伤害。',
    hint: '透镜到 P₂ 的距离要等于焦距。选中透镜可查看聚焦圈。',
    solution: '把焦距调到 4 格，在 P₁ 右侧第 3 格的铅板缺口放透镜，向右发射。',
    build: 'lens', count: 1,
    startY: 6, targetX: 9, targetY: 6,
    elements: [...leadColumn(5, 3, 5), ...leadColumn(5, 7, 9)],
  }),
  challenge({
    title: '双镜折返',
    objective: '用两面平面镜让光从 P₁ 穿过两列铅板之间的通道，击毁靶塔 P₂。',
    hint: '让第一面镜把光引向下方，第二面镜再把光送回水平方向。两面镜可以平行。',
    solution: '从 P₁ 向右 3 格放第一面镜，再向下 5 格放第二面镜。两面法线角度都设为 135°，向右发射。',
    build: 'mirror', count: 2,
    startY: 3, targetX: 9, targetY: 8,
    elements: [...leadColumn(4, 4, 11), ...leadColumn(6, 0, 7)],
  }),
];
