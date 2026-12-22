"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import {
  groupKeyDates,
  hasExportableDates,
  summarizeScanState,
  toLocalDateString,
} from "@/lib/keyDates";
import type { KeyDatesDto } from "@/lib/types";

const POLL_INTERVAL_MS = 4000;

export function useKeyDates() {
  const [data, setData] = useState<KeyDatesDto | null>(null);
  const [today, setToday] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanningRequest, setScanningRequest] = useState(false);
  const pollInFlightRef = useRef(false);

  const loadDates = useCallback(async (isBackgroundPoll = false) => {
    if (isBackgroundPoll && pollInFlightRef.current) return;
    if (isBackgroundPoll) pollInFlightRef.current = true;
    try {
      const next = await apiGet<KeyDatesDto>("/dates");
      setToday(toLocalDateString(new Date()));
      setData(next);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      if (!isBackgroundPoll) {
        setError(err instanceof ApiError ? err.message : "Failed to load key dates.");
      }
    } finally {
      if (isBackgroundPoll) {
        pollInFlightRef.current = false;
      } else {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setToday(toLocalDateString(new Date()));
    void loadDates();
    const syncToday = () => setToday(toLocalDateString(new Date()));
    window.addEventListener("focus", syncToday);
    return () => window.removeEventListener("focus", syncToday);
  }, [loadDates]);

  const summary = useMemo(
    () => summarizeScanState(data?.documents ?? []),
    [data?.documents],
  );
  const isScanning = summary.scanning.length > 0;

  useEffect(() => {
    if (!isScanning) return;
    const timer = window.setInterval(() => {
      void loadDates(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isScanning, loadDates]);

  const retryLoad = useCallback(() => {
    setLoading(true);
    void loadDates();
  }, [loadDates]);

  const handleScan = useCallback(async () => {
    if (scanningRequest) return;
    setScanningRequest(true);
    setScanError(null);
    try {
      const result = await apiPost<{ queued: number }>("/dates/scan");
      if (result.queued === 0) {
        toast.info("No documents needed scanning.");
      }
      await loadDates();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setScanError(err instanceof ApiError ? err.message : "Failed to start scan.");
    } finally {
      setScanningRequest(false);
    }
  }, [loadDates, scanningRequest]);

  const grouped = useMemo(
    () => (data && today ? groupKeyDates(data.dates, today) : null),
    [data, today],
  );
  const canExport = useMemo(
    () => (data && today ? hasExportableDates(data.dates, today) : false),
    [data, today],
  );

  return {
    data,
    today,
    loading,
    error,
    scanError,
    scanningRequest,
    summary,
    grouped,
    canExport,
    retryLoad,
    handleScan,
  };
}
