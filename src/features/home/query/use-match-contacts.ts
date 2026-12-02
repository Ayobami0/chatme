import { queryKeys } from "@core/query/keys";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DiscoveryService } from "@services/discovery";
import { countBucket, track } from "@core/analytics";

export function useMatchContacts() {
  return useMutation({
    mutationFn: (phoneNumbers: string[]) =>
      DiscoveryService.matchContacts({ phoneNumbers }),
  });
}

export function useSearchUsers(query: string) {
  return useQuery({
    queryKey: queryKeys.search(query),
    queryFn: async () => {
      const result = await DiscoveryService.searchUsers(query);
      // Sizes only, in buckets; the query text is never sent.
      track("search_completed", {
        search_scope: "users",
        result_count_bucket: countBucket(result.items?.length ?? 0),
        query_length_bucket: countBucket(query.trim().length),
      });
      return result;
    },
    enabled: false,
  });
}
