// src/context/FlowContext.jsx
// 실행 → 동승자 확인(F-01) → 위치 권한(F-02) 의 진행 상태.
// 2026-12-07: 동승자 확인 화면은 뺐다 — 운전자가 음성 비서로 묻는 앱이 되면서 늘 확인된 것으로 둔다(passenger 는 호환용으로 남김).
import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { REVIEW_MOCK } from "../dev/reviewMock";

const FlowContext = createContext(null);

export function FlowProvider({ children }) {
  const [passenger, setPassenger] = useState(true);
  const [permission, setPermission] = useState(REVIEW_MOCK?.permission || "unknown"); // unknown | granted | denied
  const [dataNoticeSeen, setDataNoticeSeen] = useState(!!REVIEW_MOCK?.notice);
  const [destination, setDestination] = useState(REVIEW_MOCK?.destination || null); // { name, address, lat, lng } — 선택 기능

  const resetDrive = useCallback(() => {
    setPermission("unknown");
    setDataNoticeSeen(false);
    setDestination(null);
  }, []);

  const value = useMemo(
    () => ({
      passenger,
      setPassenger,
      permission,
      setPermission,
      dataNoticeSeen,
      setDataNoticeSeen,
      destination,
      setDestination,
      resetDrive,
    }),
    [passenger, permission, dataNoticeSeen, destination, resetDrive]
  );

  return <FlowContext.Provider value={value}>{children}</FlowContext.Provider>;
}

export function useFlow() {
  return useContext(FlowContext);
}
