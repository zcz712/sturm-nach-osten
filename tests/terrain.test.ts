import { describe, expect, it } from 'vitest';
import { loadRulesData } from '../src/core/rules-data.js';

describe('地形效果表（地图直读转录）', () => {
  const data = loadRulesData();

  it('格内地形 10 种、格边地形 5 种，id 唯一', () => {
    expect(data.terrain.hexTerrain).toHaveLength(10);
    expect(data.terrain.edgeTerrain).toHaveLength(5);
    const ids = [...data.terrain.hexTerrain, ...data.terrain.edgeTerrain].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('平地进入费用 1；山地/沼泽装甲 2、其他 1', () => {
    const byId = (id: string) =>
      [...data.terrain.hexTerrain, ...data.terrain.edgeTerrain].find((r) => r.id === id)!;
    expect(byId('clear').facts['moveCost']).toBe(1);
    expect(byId('mountain').facts).toMatchObject({ moveCostArmor: 2, moveCostOther: 1 });
    expect(byId('swamp').facts).toMatchObject({ moveCostAxisArmor: 2, moveCostOther: 1 });
  });

  it('沼泽：轴心攻击用表B（基础）、封冻视为平地', () => {
    const swamp = data.terrain.hexTerrain.find((r) => r.id === 'swamp')!;
    expect(swamp.facts['crtOverrideB']).toBe('basic-game-axis-attack');
    expect(swamp.other.join(';')).toContain('封冻');
  });

  it('河流格边：跨河战力比左移 1 列；海峡防御方战斗力 x2', () => {
    const river = data.terrain.edgeTerrain.find((r) => r.id === 'river-edge')!;
    expect(river.facts['riverAttackColumnShift']).toBe(-1);
    expect(river.combat.join(';')).toContain('注意7.7.1例外');
    const strait = data.terrain.edgeTerrain.find((r) => r.id === 'strait-edge')!;
    expect(strait.facts['straitDefenseMultiplier']).toBe(2);
  });

  it('斯大林防线依赖可选规则 21.2', () => {
    const stalin = data.terrain.edgeTerrain.find((r) => r.id === 'stalin-line-edge')!;
    expect(stalin.facts['requiresOptionalRule']).toBe('21.2');
  });

  it('关键注释齐备：封冻线三种、灰色地带禁入、胜利点城市注记', () => {
    const ids = data.terrain.annotations.map((a) => a.id);
    expect(ids).toContain('river-freeze-lines');
    expect(ids).toContain('soviet-gray-zone-ban');
    expect(ids).toContain('vp-city-notes');
  });
});

describe('堆叠限制（地图直读）', () => {
  const data = loadRulesData();

  it('总堆叠 7、装甲 5，部署补员/增援不占原有堆叠', () => {
    expect(data.stacking.maxStackPoints).toBe(7);
    expect(data.stacking.maxArmorStackPoints).toBe(5);
    expect(data.stacking.deploymentExemptFromExistingStack).toBe(true);
    expect(data.stacking.checkPoints).toHaveLength(2);
  });
});
