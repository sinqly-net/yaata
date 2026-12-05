import {patchState, signalStore, withMethods, withProps, withState} from '@ngrx/signals';
import {inject} from '@angular/core';
import {Request, RequestMethode, RequestType} from 'types/Request';
import {RequestHistory} from 'types/RequestHistory';
import {Requesting} from 'services/requesting';
import {UUID} from 'types/UUID';
import {Subscription} from 'rxjs';
import {injectServiceTranslations} from 'services/service-translations';

export interface StreamResult {
  status: 'running' | 'ended' | 'cancelled' | 'error';
  statusCode: number;
  headers: Record<string, string>;
  text: string;
  truncated: boolean;
  error: string | null;
}

const MAX_STREAM_TEXT = 256 * 1024;

interface CurrentRequestState extends Omit<Request, 'folder_id'> {
  folderId: UUID | null;
  request_type: RequestType;
  isExecuting: boolean;
  result: RequestHistory | null;
  executionHistory: RequestHistory[];
  isHistoryLoading: boolean;
  selectedHistoryId: UUID | null;
  errorMessage: string | null;
  isStale: boolean;
  stream: StreamResult | null;
}

const initialState: CurrentRequestState = {
  id: '',
  folderId: null,
  created_at: new Date(),
  updated_at: undefined,
  name: '',
  url: '',
  body: {},
  query_params: [],
  headers: [],
  method: 'GET',
  request_type: 'http',
  mqtt_config: null,
  history: [],
  isExecuting: false,
  result: null,
  executionHistory: [],
  isHistoryLoading: false,
  selectedHistoryId: null,
  errorMessage: null,
  isStale: false,
  stream: null,
};

export const CurrentRequestStore = signalStore(
  {providedIn: 'root'},
  withState(initialState),
  withProps(() => ({
    _requesting: inject(Requesting),
    _translate: injectServiceTranslations(),
    _execution: {subscription: null as Subscription | null, generation: 0},
  })),
  withMethods(store => ({
    setRequest(request: Request) {
      this.cancelExecution();
      const {folder_id, ...requestData} = request;
      patchState(store, {
        ...requestData,
        folderId: folder_id ?? null,
        request_type: request.request_type ?? 'http',
        result: null,
        selectedHistoryId: null,
        errorMessage: null,
        isStale: false,
        stream: null,
      });

      if ((request.request_type ?? 'http') !== 'http') {
        patchState(store, {executionHistory: [], isHistoryLoading: false, selectedHistoryId: null});
      } else if (request.id) {
        this.loadHistory(request.id);
      } else {
        patchState(store, {executionHistory: []});
      }
    },

    setUrl(url: string | null) {
      if (url !== null && url !== undefined) {
        patchState(store, {url});
      }
    },

    setMethod(method: RequestMethode) {
      patchState(store, {method});
    },

    update(update: Partial<Request>) {
      patchState(store, {...update});
    },

    clear() {
      this.cancelExecution();
      patchState(store, {
        id: '',
        folderId: null,
        name: '',
        url: '',
        body: {},
        query_params: [],
        headers: [],
        method: 'GET',
        result: null,
        executionHistory: [],
        selectedHistoryId: null,
        errorMessage: null,
        isStale: false,
        stream: null,
      });
    },

    markStale() {
      if (store.id()) patchState(store, {isStale: true});
    },

    loadHistory(requestId?: UUID) {
      const id = requestId || store.id();
      if (!id || store.request_type() === 'websocket') return;

      patchState(store, {isHistoryLoading: true});
      store._requesting.getHistory(id).subscribe({
        next: (historyList) => {
          if (store.id() !== id) return;
          patchState(store, {
            executionHistory: historyList || [],
            isHistoryLoading: false,
          });
          if (historyList && historyList.length > 0 && !store.result() && !store.stream() && !store.isExecuting()) {
            patchState(store, {
              result: historyList[0],
              selectedHistoryId: historyList[0].id,
            });
          }
        },
        error: (err) => {
          console.error('Failed to load request history:', err);
          patchState(store, {isHistoryLoading: false});
        },
      });
    },

    selectHistoryItem(item: RequestHistory) {
      this.cancelExecution();
      patchState(store, {
        result: item,
        selectedHistoryId: item.id,
        stream: null,
      });
    },

    restoreSnapshot(item: RequestHistory) {
      if (!item.request_data) return;
      const data = item.request_data;
      patchState(store, {
        ...(data.url ? {url: data.url} : {}),
        ...(data.method ? {method: data.method as RequestMethode} : {}),
        ...(data.headers ? {headers: data.headers} : {}),
        ...(data.query_params ? {query_params: data.query_params} : {}),
        ...(data.body !== undefined ? {body: data.body} : {}),
      });
    },

    sendRequest() {
      if (store.request_type() !== 'http') return;
      this.cancelExecution();
      const reqObj: Request = {
        id: store.id(),
        created_at: store.created_at(),
        updated_at: store.updated_at?.(),
        name: store.name(),
        url: store.url(),
        body: store.body(),
        query_params: store.query_params(),
        headers: store.headers(),
        method: store.method(),
        request_type: store.request_type(),
      };

      patchState(store, {isExecuting: true, errorMessage: null, stream: null, result: null, selectedHistoryId: null});
      const generation = ++store._execution.generation;

      store._execution.subscription = store._requesting.executeStreaming(reqObj).subscribe({
        next: (frame) => {
          if (generation !== store._execution.generation) return;
          if (frame.type === 'start') {
            patchState(store, {stream: {status: 'running', statusCode: frame.status_code, headers: frame.headers, text: '', truncated: false, error: null}});
          } else if (frame.type === 'chunk') {
            const stream = store.stream();
            if (!stream) return;
            const text = stream.text + frame.data;
            patchState(store, {stream: {...stream, text: text.slice(-MAX_STREAM_TEXT), truncated: stream.truncated || text.length > MAX_STREAM_TEXT}});
          } else if (frame.type === 'end') {
            const stream = store.stream();
            if (stream) patchState(store, {isExecuting: false, stream: {...stream, status: 'ended'}});
          } else if (frame.type === 'result') {
            const resultHistory = frame.result;
            const updatedHistory = [resultHistory, ...store.executionHistory().filter(h => h.id !== resultHistory.id)];
            patchState(store, {isExecuting: false, result: resultHistory, executionHistory: updatedHistory, selectedHistoryId: resultHistory.id});
          } else if (frame.type === 'error') {
            const stream = store.stream();
            if (stream) {
              patchState(store, {isExecuting: false, stream: {...stream, status: 'error', error: frame.message}, errorMessage: frame.message});
            } else {
              patchState(store, {
                isExecuting: false,
                errorMessage: frame.message,
                result: {id: 'error-' + Date.now(), ok: false, status: 0, status_text: 'Error', body: null,
                  error: frame.message, request_id: reqObj.id, duration_ms: 0, created_at: new Date()},
              });
            }
          }
        },
        error: (err) => {
          if (generation !== store._execution.generation) return;
          console.error('Request execution error:', err);
          const stream = store.stream();
          if (stream) {
            const message = err.message || store._translate.instant('service.errors.streamTransferFailed');
            patchState(store, {isExecuting: false, stream: {...stream, status: 'error', error: message}, errorMessage: message});
            return;
          }
          const errorResult: RequestHistory = {
            id: 'error-' + Date.now(),
            ok: false,
            status: err.status || 0,
            status_text: err.statusText || 'Error',
            headers: err.headers || null,
            body: err.error || null,
            error: err.message || err,
            request_id: store.id(),
            duration_ms: 0,
            created_at: new Date(),
            request_data: {
              url: store.url(),
              method: store.method(),
              headers: store.headers(),
              query_params: store.query_params(),
              body: store.body(),
            },
          };
          patchState(store, {
            isExecuting: false,
            result: errorResult,
            errorMessage: err.message || store._translate.instant('service.errors.executionFailed'),
          });
        },
      });
    },

    cancelExecution() {
      store._execution.generation++;
      store._execution.subscription?.unsubscribe();
      store._execution.subscription = null;
      const stream = store.stream();
      patchState(store, {isExecuting: false, ...(stream?.status === 'running' ? {stream: {...stream, status: 'cancelled' as const}} : {})});
    },

    toObject() {
      return {
        id: store.id(),
        created_at: store.created_at(),
        updated_at: store.updated_at?.(),
        name: store.name(),
        url: store.url(),
        body: store.body(),
        query_params: store.query_params(),
        headers: store.headers(),
        method: store.method(),
        request_type: store.request_type(),
        history: store.history?.(),
      } as Request;
    },
  }))
);
