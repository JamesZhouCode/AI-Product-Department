import { useEffect, useState } from 'react';
import { fetchOffChainRelations } from '../admin/atlasBackend';

/**
 * 当前选中企业的「链外供销关系」（对端企业不在链上、没有坐标）。
 *
 * 关系这些行在首屏 trim 包里被后端裁掉（10 万行 → 3 千行），选中时按需向后端
 * 单拉一次；切企业立即清空旧数据，避免上一家的对端点位闪现在新企业周围。
 * 后端不可用（纯静态分片 / 服务未启动）时静默降级为无数据，不打断地图。
 */
const EMPTY_STATE = { relations: [], peerCount: 0, total: 0, loading: false, error: '' };

export function useOffChainRelations({ industryId, companyName }) {
  const [state, setState] = useState(EMPTY_STATE);

  useEffect(() => {
    if (!industryId || !companyName) {
      setState(EMPTY_STATE);
      return undefined;
    }
    let cancelled = false;
    setState({ ...EMPTY_STATE, loading: true });
    fetchOffChainRelations(industryId, companyName)
      .then((result) => {
        if (!cancelled) setState({ ...result, loading: false, error: '' });
      })
      .catch((error) => {
        if (!cancelled) {
          setState({ ...EMPTY_STATE, error: String(error?.message || error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [companyName, industryId]);

  return state;
}
