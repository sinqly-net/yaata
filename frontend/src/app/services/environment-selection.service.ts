import {computed, inject, Injectable, signal} from '@angular/core';
import {CollectionEnvironment} from 'types/CollectionEnvironment';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionService} from 'services/collection.service';
import {UUID} from 'types/UUID';
import {injectServiceTranslations} from 'services/service-translations';

const STORAGE_PREFIX = 'yaata_collection_environment_';

@Injectable({providedIn: 'root'})
export class EnvironmentSelectionService {
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly collectionService = inject(CollectionService);
  private readonly translate = injectServiceTranslations();
  private readonly selectedCollectionId = signal<UUID | null>(null);
  private readonly selectedId = signal<UUID | null>(null);
  private readonly requestVersion = signal(0);

  readonly environments = signal<CollectionEnvironment[]>([]);
  readonly isLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);

  readonly selectedEnvironmentId = computed(() => {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection || collection.id !== this.selectedCollectionId()) return null;
    const environmentId = this.selectedId();
    return this.environments().some(environment => environment.id === environmentId) ? environmentId : null;
  });

  readonly selectedEnvironment = computed<CollectionEnvironment | null>(() => {
    const collection = this.globalSelectionStore.selectedCollection?.();
    const environmentId = this.selectedEnvironmentId();
    return collection ? this.environments().find(environment => environment.id === environmentId) ?? null : null;
  });

  selectCollection(collectionId: UUID | null) {
    const requestVersion = this.requestVersion() + 1;
    this.requestVersion.set(requestVersion);
    this.selectedCollectionId.set(collectionId);
    this.selectedId.set(null);
    this.environments.set([]);
    this.errorMessage.set(null);

    if (!collectionId) {
      this.isLoading.set(false);
      return;
    }

    const savedId = this.readSavedId(collectionId);
    this.isLoading.set(true);
    this.collectionService.getEnvironments(collectionId).subscribe({
      next: response => {
        if (this.requestVersion() !== requestVersion || this.selectedCollectionId() !== collectionId) return;
        const environments = response.environments ?? [];
        const selectedId = environments.some(environment => environment.id === savedId) ? savedId : null;
        this.environments.set(environments);
        this.selectedId.set(selectedId);
        if (savedId && !selectedId) this.writeSavedId(collectionId, null);
        this.isLoading.set(false);
      },
      error: () => {
        if (this.requestVersion() !== requestVersion || this.selectedCollectionId() !== collectionId) return;
        this.errorMessage.set(this.translate.instant('service.errors.environmentsLoadFailed'));
        this.isLoading.set(false);
      },
    });
  }

  setEnvironments(collectionId: UUID, environments: CollectionEnvironment[]) {
    if (this.selectedCollectionId() !== collectionId) return;
    this.requestVersion.update(version => version + 1);
    this.isLoading.set(false);
    this.environments.set(environments);
    const selectedId = this.selectedId();
    if (selectedId && !environments.some(environment => environment.id === selectedId)) {
      this.selectedId.set(null);
      this.writeSavedId(collectionId, null);
    }
    this.errorMessage.set(null);
  }

  selectEnvironment(environmentId: UUID | null) {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection) return;
    const validId = this.environments().some(environment => environment.id === environmentId) ? environmentId : null;
    this.selectedCollectionId.set(collection.id);
    this.selectedId.set(validId);
    this.writeSavedId(collection.id, validId);
  }

  private readSavedId(collectionId: UUID): UUID | null {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_PREFIX + collectionId);
    } catch {
      return null;
    }
  }

  private writeSavedId(collectionId: UUID, environmentId: UUID | null) {
    try {
      if (typeof localStorage === 'undefined') return;
      if (environmentId) localStorage.setItem(STORAGE_PREFIX + collectionId, environmentId);
      else localStorage.removeItem(STORAGE_PREFIX + collectionId);
    } catch {
      // Ignore unavailable browser storage.
    }
  }
}