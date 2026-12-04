import {UUID} from 'types/UUID';

export interface CollectionEnvironment {
  id: UUID;
  name: string;
  variables: Record<string, string>;
}