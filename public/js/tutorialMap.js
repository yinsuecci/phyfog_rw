/** 教程地图：P1 你 · 友军 P2 · 敌军 P3 + 信标与练习空间 */
export const TUTORIAL_MAP = {
  version: '1.3',
  meta: { name: '新手教程', editor: 'tutorial' },
  settings: {
    gridSize: 24,
    cellSize: 20,
    initialEnergy: 280,
    visibilityRange: 5,
    playerCount: 3,
    teamCount: 2,
    teams: [
      { id: 1, name: '蓝队', color: '#3b82f6' },
      { id: 2, name: '红队', color: '#ef4444' },
    ],
    fireCooldown: 1,
    defaultHp: {
      player_tower: 100,
      attack_tower: 80,
      solar: 50,
      wall: 100,
    },
    defaultBeaconActivation: 8,
    winConditions: {
      captureAllBeacons: false,
      destroyEnemyMainTower: false,
    },
  },
  players: [
    { id: 1, teamId: 1, x: 6, y: 10, angle: 0, hp: 100, color: '#3b82f6' },
    { id: 2, teamId: 1, x: 9, y: 7, angle: 135, hp: 100, color: '#22c55e' },
    { id: 3, teamId: 2, x: 15, y: 10, angle: 180, hp: 30, color: '#ef4444' },
  ],
  elements: [
    { type: 'wall', x: 6, y: 6, hp: 38 },
    { type: 'mirror', x: 2, y: 10, angle: 90 },
    { type: 'beacon', x: 12, y: 10, activationThreshold: 8 },
    { type: 'wall', x: 13, y: 10, hp: 60 },
  ],
  beacons: [{ x: 12, y: 10, activationThreshold: 8 }],
};
