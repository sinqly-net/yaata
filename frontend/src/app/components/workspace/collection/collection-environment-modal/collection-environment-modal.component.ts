import {Component, inject, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {VariableInputComponent} from 'components/variable-input/variable-input.component';
import {CollectionEnvironment} from 'types/CollectionEnvironment';
import {CollectionService} from 'services/collection.service';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {UUID} from 'types/UUID';
import {I18nPipe} from 'pipes/i18n.pipe';

interface EnvironmentVariableDraft {
  key: string;
  value: string;
}

interface EnvironmentDraft {
  id: string;
  name: string;
  variables: EnvironmentVariableDraft[];
}

@Component({
  selector: 'app-collection-environment-modal',
  imports: [FormsModule, VariableInputComponent, I18nPipe],
  templateUrl: './collection-environment-modal.component.html',
})
export class CollectionEnvironmentModalComponent {
  private readonly collectionService = inject(CollectionService);
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly environmentSelection = inject(EnvironmentSelectionService);

  readonly isOpen = signal(false);
  readonly environments = signal<EnvironmentDraft[]>([]);
  readonly isLoading = signal(false);
  readonly hasLoadedEnvironments = signal(false);
  readonly isSaving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly errorKey = signal<string | null>(null);
  readonly errorVariable = signal('');
  private loadRequest = 0;
  private activeCollectionId: UUID | null = null;

  open() {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection) return;
    const requestId = ++this.loadRequest;
    this.activeCollectionId = collection.id;
    this.environments.set([]);
    this.isLoading.set(true);
    this.hasLoadedEnvironments.set(false);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isOpen.set(true);
    this.collectionService.getEnvironments(collection.id).subscribe({
      next: response => {
        if (requestId !== this.loadRequest || !this.isOpen() || this.activeCollectionId !== collection.id) return;
        this.environments.set((response.environments ?? []).map(environment => ({
          id: environment.id,
          name: environment.name,
          variables: Object.entries(environment.variables ?? {}).map(([key, value]) => ({key, value})),
        })));
        this.isLoading.set(false);
        this.hasLoadedEnvironments.set(true);
      },
      error: error => {
        if (requestId !== this.loadRequest || !this.isOpen() || this.activeCollectionId !== collection.id) return;
        this.errorMessage.set(error?.error?.detail || null);
        this.errorKey.set(error?.error?.detail ? null : 'workspace.environment.errors.load');
        this.isLoading.set(false);
      },
    });
  }

  close() {
    if (this.isSaving()) return;
    this.loadRequest++;
    this.isOpen.set(false);
  }

  addEnvironment() {
    this.environments.update(environments => [...environments, {
      id: this.createEnvironmentId(),
      name: `Environment ${environments.length + 1}`,
      variables: [],
    }]);
  }

  removeEnvironment(index: number) {
    this.environments.update(environments => environments.filter((_, environmentIndex) => environmentIndex !== index));
  }

  updateEnvironmentName(index: number, name: string) {
    this.environments.update(environments => environments.map((environment, environmentIndex) =>
      environmentIndex === index ? {...environment, name} : environment
    ));
  }

  addVariable(index: number) {
    this.environments.update(environments => environments.map((environment, environmentIndex) => {
      if (environmentIndex !== index) return environment;
      const existingKeys = new Set(environment.variables.map(variable => variable.key));
      let key = 'KEY';
      let suffix = 2;
      while (existingKeys.has(key)) key = `KEY_${suffix++}`;
      return {...environment, variables: [...environment.variables, {key, value: ''}]};
    }));
  }

  removeVariable(environmentIndex: number, variableIndex: number) {
    this.environments.update(environments => environments.map((environment, index) =>
      index === environmentIndex
        ? {...environment, variables: environment.variables.filter((_, itemIndex) => itemIndex !== variableIndex)}
        : environment
    ));
  }

  updateVariable(environmentIndex: number, variableIndex: number, property: keyof EnvironmentVariableDraft, value: string) {
    this.environments.update(environments => environments.map((environment, index) =>
      index === environmentIndex
        ? {
          ...environment,
          variables: environment.variables.map((variable, itemIndex) =>
            itemIndex === variableIndex ? {...variable, [property]: value} : variable
          ),
        }
        : environment
    ));
  }

  save() {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection || collection.id !== this.activeCollectionId || this.isSaving() || !this.hasLoadedEnvironments()) return;

    const environments = this.environments();
    const names = environments.map(environment => environment.name.trim().toLowerCase());
    if (names.some(name => !name) || new Set(names).size !== names.length) {
      this.errorMessage.set(null);
      this.errorKey.set('workspace.environment.errors.nameUnique');
      return;
    }

    const entries: CollectionEnvironment[] = [];
    for (const environment of environments) {
      const variables: Record<string, string> = {};
      for (const variable of environment.variables) {
        const key = variable.key.trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || Object.prototype.hasOwnProperty.call(variables, key)) {
          this.errorMessage.set(null);
          this.errorVariable.set(key);
          this.errorKey.set('workspace.environment.errors.variableInvalid');
          return;
        }
        variables[key] = variable.value;
      }
      entries.push({id: environment.id, name: environment.name.trim(), variables});
    }

    this.isSaving.set(true);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.collectionService.updateEnvironments(collection.id, entries).subscribe({
      next: response => {
        this.environmentSelection.setEnvironments(collection.id, response.environments);
        this.isSaving.set(false);
        this.isOpen.set(false);
      },
      error: error => {
        this.errorMessage.set(error?.error?.detail || null);
        this.errorKey.set(error?.error?.detail ? null : 'workspace.environment.errors.save');
        this.isSaving.set(false);
      },
    });
  }

  private createEnvironmentId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
      const random = Math.random() * 16 | 0;
      return (character === 'x' ? random : (random & 0x3 | 0x8)).toString(16);
    });
  }
}