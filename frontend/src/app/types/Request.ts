import {Base} from 'types/Base';
import {TKeyValueList} from 'types/KeyValue';
import {HttpHeaders} from '@angular/common/http';
import {UUID} from 'types/UUID';

export const RequestMethodes = ['GET', 'PUT', 'POST', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'] as const
export type RequestMethode = typeof RequestMethodes[number]
export const RequestTypes = ['http', 'websocket', 'kafka', 'mqtt'] as const
export type RequestType = typeof RequestTypes[number]

export type KafkaSecurityProtocol = 'PLAINTEXT' | 'SSL' | 'SASL_PLAINTEXT' | 'SASL_SSL'
export type KafkaSaslMechanism = 'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512'

export interface KafkaRequestConfig {
  broker: string;
  topic: string;
  action: 'publish' | 'consume';
  consumer_group: string;
  offset: 'earliest' | 'latest';
  payload: unknown;
  security_protocol: KafkaSecurityProtocol;
  sasl_mechanism: KafkaSaslMechanism | null;
  sasl_plain_username: string | null;
  sasl_plain_password: string | null;
}

export interface MqttRequestConfig {
  host: string;
  port: number;
  topic: string;
  action: 'publish' | 'subscribe';
  payload: string;
  qos: 0 | 1 | 2;
  tls: boolean;
  username: string | null;
  password: string | null;
}

// Base for FE result when a call is made and the history that is stored in the DB
export interface IRequestResultBase {
  ok: boolean;
  status: number;
  status_text: string;
  headers: HttpHeaders;
  body: unknown | null;
  error: unknown | null;
}

// historic entries, stored in the DB
export interface IRequestHistory extends Base, IRequestResultBase {
  request: Request; // the state the request had when it got executed. field "history" is left out because of performance issues
}

// return value when a call is made in the FE
export interface IRequestResult extends IRequestResultBase {
  url: string | null;
}

// the request stored in DB
export interface Request extends Base {
  folder_id?: UUID;
  sort_order?: number | null;
  request_type?: RequestType;
  kafka_config?: KafkaRequestConfig | null;
  mqtt_config?: MqttRequestConfig | null;
  name: string;
  url: string;
  body: any;
  query_params: TKeyValueList;
  headers: TKeyValueList;
  method: RequestMethode;
  history?: IRequestHistory[];
}
