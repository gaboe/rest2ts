import { Schema, SwaggerSchema } from "../models/SwaggerSchema";
import { EndpointDescription, MethodType } from "./ApiDescriptionGenerator";
import { render } from "../renderers/Renderer";
import { Just, Maybe } from "purify-ts";

export const sanitizeTypeName = (typeName: string | undefined) =>
  typeName?.replace(/[^a-zA-Z0-9]/g, "_");

export const getTypeNameFromRef = (ref: string) => ref?.split("/").reverse()[0];

export const getTypeNameFromSchema = (
  schema: Schema,
  swagger: SwaggerSchema,
) => {
  if (schema.$ref) {
    return sanitizeTypeName(getTypeNameFromRef(schema.$ref));
  }

  if (
    schema.type === "object" &&
    schema.properties &&
    Object.keys(schema.properties).length > 0
  ) {
    let propertyRenderer = renderProperties(swagger);
    return "{" + propertyRenderer(schema) + "}";
  }

  switch (schema.type) {
    case "number":
    case "integer":
      return "number";

    default:
      return schema.type ?? "any";
  }
};

export function getStatusCode(status: string, methodType: MethodType) {
  if (status !== "default") {
    return parseInt(status);
  }

  switch (methodType) {
    case "POST":
      return 201;
    case "DELETE":
      return 204;
    default:
      return 200;
  }
}

export const renderProperties =
  (swagger: SwaggerSchema) =>
  (schema: Schema, isEnumDeclaration: boolean = false, level = 1): string => {
    if (
      schema.type === "object" &&
      !!Object.keys(schema?.properties ?? {}).length
    ) {
      const properties = Object.keys(schema.properties ?? {})
        .map(op => {
          const childProp = (schema.properties as any)[op] as Schema;

          const type = renderProperties(swagger)(
            childProp,
            undefined,
            level + 1,
          );

          const isNullable: boolean = (childProp as any).nullable;
          const isNameArray = op.endsWith("[]");
          const isNestedObject =
            childProp.type === "object" &&
            !!Object.keys(childProp?.properties ?? {}).length;
          const propertyName = isNameArray ? `"${op}"` : op;

          const view = {
            name: isNullable ? `${propertyName}?` : propertyName,
            type,
          };
          if (isNestedObject) {
            return render(
              `{{{ name }}}: {\n${"\t".repeat(level + 1)}{{{ type }}}\n${"\t".repeat(level)}}${isNullable ? " | null" : ""};`,
              view,
            );
          }
          return render(
            `{{{ name }}}: {{{ type }}}${isNullable ? " | null" : ""};`,
            view,
          );
        })
        .join("\n" + "\t".repeat(level));
      return properties.concat(addSchemaAllOf(schema.allOf ?? null, swagger));
    } else if (
      schema.type === "object" &&
      !!Object.keys(schema?.additionalProperties ?? {}).length
    ) {
      const type = renderProperties(swagger)(
        schema.additionalProperties as Schema,
      );

      const isNullable: boolean = (schema.additionalProperties as any).nullable;

      return render(
        isNullable
          ? "{ [key: string | number]: {{type}} } | null"
          : "{ [key: string | number]: {{type}} }",
        { type },
      );
    } else if (schema.enum) {
      const sanitizeEnumKey = (name: string | number) => {
        const nameStr = String(name);

        if (/^-[0-9]+$/.test(nameStr)) {
          return `_neg${nameStr.slice(1)}`;
        }

        const hasInvalidChars = /[^a-zA-Z0-9_]/.test(nameStr);

        if (hasInvalidChars) {
          const words = nameStr
            .split(/[^a-zA-Z0-9]+/)
            .filter(word => word.length > 0);
          const pascalCase = words
            .map(
              word =>
                word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
            )
            .join("");

          return /^[0-9]/.test(pascalCase) ? `_${pascalCase}` : pascalCase;
        }

        return /^[0-9]/.test(nameStr) ? `_${nameStr}` : nameStr;
      };

      return isEnumDeclaration
        ? schema.enum.map(e => `${sanitizeEnumKey(e)} = "${e}"`).join(",\n\t")
        : schema.enum.map(e => `"${e}"`).join(" | ");
    } else if (schema.allOf) {
      return schema.allOf
        .sort((a, b) => {
          if (a.$ref && b.$ref) {
            return a.$ref.localeCompare(b.$ref);
          }
          if (a.$ref || b.$ref) {
            return a.$ref ? -1 : 1;
          }
          return 0;
        })
        .map((x, index) => {
          if (x.$ref) {
            const typeName = getTypeNameFromRef(x.$ref)!;
            const tt = swagger.components.schemas[typeName]!;
            const sanitizedTypeName = sanitizeTypeName(typeName);
            if (schema.type === "object") {
              return renderProperties(swagger)(tt);
            } else if (
              tt.type === "object" ||
              (schema.allOf?.length ?? 0) > 0
            ) {
              return sanitizedTypeName!;
            }
            return `typeof ${sanitizedTypeName}`;
          }

          if (!!x.required) {
            console.error(x);
            console.error(renderProperties(swagger)(x));
          }

          if (!schema.type && schema.allOf?.[index - 1]?.$ref) {
            return `& {\n\t${renderProperties(swagger)(x)}\n}`;
          }
          return renderProperties(swagger)(x);
        })
        .join("\n\t");
    } else if (schema.type) {
      switch (schema.type) {
        case "string":
          return schema.format === "binary" ? "File" : "string";
        case "integer":
          return "number";
        case "object":
          return "unknown";
        case "array": {
          const arrayTypeSchema = Maybe.fromNullable(schema.items)
            .chain(e => (e instanceof Array ? Just(e[0]) : Just(e)))
            .chain(e => {
              if (e!.enum) {
                return Just(
                  `${e!.enum
                    .map(e => (isNaN(parseInt(e)) ? `"${e}"` : e))
                    .join(" | ")}`,
                );
              }

              if (e?.type === "object") {
                return Just(`{\n\t${renderProperties(swagger)(e!)}\n}`);
              }

              return Just(
                e!.$ref
                  ? sanitizeTypeName(getTypeNameFromRef(e!.$ref))
                  : renderProperties(swagger)(e!),
              );
            })
            .orDefault("");

          return `${
            arrayTypeSchema?.includes("|")
              ? `(${arrayTypeSchema})`
              : arrayTypeSchema
          }[]`;
        }
        default:
          return (schema.type || schema.allOf) as string;
      }
    } else if (schema.$ref) {
      return schema.$ref.split("/").reverse()[0]!;
    } else if ((schema as any).oneOf) {
      const oneOf = (schema as any).oneOf as Schema[];

      return oneOf.map(e => renderProperties(swagger)(e)).join(" | ");
    } else {
      return "any";
    }
  };

const addSchemaAllOf = (
  allOf: Schema[] | null,
  swagger: SwaggerSchema,
): string => {
  if (!allOf?.length) {
    return "";
  }

  const properties = allOf
    .filter(x => !!x.$ref)
    .map(({ $ref }) => {
      const typeName = getTypeNameFromRef($ref!)!;
      const t = swagger.components.schemas[typeName];
      return renderProperties(swagger)(t!);
    })
    .join("\n\t");

  return `\n\t${properties}`;
};

const getRequestBodyOperation = (endpointDescription: EndpointDescription) => {
  switch (endpointDescription.methodType) {
    case "POST":
      return endpointDescription.pathObject.post;
    case "PUT":
      return endpointDescription.pathObject.put;
    case "PATCH":
      return endpointDescription.pathObject.patch;
    default:
      return undefined;
  }
};

const isMultipartRequest = (
  endpointDescription: EndpointDescription,
): boolean => {
  const content =
    getRequestBodyOperation(endpointDescription)?.requestBody?.content;
  const multipart = content?.["multipart/form-data"];
  const json = content?.["application/json"];

  if (!multipart) {
    return false;
  }

  if (!json) {
    return true;
  }

  return !!json.schema?.$ref && json.schema.$ref === multipart.schema?.$ref;
};

export const getMultipartConversion = (
  endpointDescription: EndpointDescription,
  formattedRequestContractType: string,
  paramType: string,
  paramName: string,
): string => {
  const isMultipart = isMultipartRequest(endpointDescription);

  if (!!formattedRequestContractType) {
    return `const requestData = getApiRequestData<${paramType}>(${paramName}, ${isMultipart});\n`;
  }

  return `const requestData = getApiRequestData<object>(undefined, ${isMultipart});\n`;
};
